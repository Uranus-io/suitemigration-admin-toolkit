/**
 * @NApiVersion 2.1
 * @NScriptType MapReduceScript
 * @version 1.0.0
 *
 * Name: SuiteMigration Admin Toolkit
 * Description: Automated bulk cleanup and data reset utility for NetSuite Admins & Consultants.
 * Publisher: SuiteMigration (https://suitemigration.com)
 * License: SuiteMigration Free Utility License
 *          https://github.com/Uranus-io/suitemigration-admin-toolkit/blob/main/LICENSE
 *
 * Copyright (c) 2026 SuiteMigration. All rights reserved.
 * Provided "AS IS" without warranty of any kind.
 *
 * Map/Reduce script to delete records by subsidiary.
 * Handles subcustomers, contacts, and entity relationships before deletion.
 *
 * Performance Optimizations:
 * - Uses Reduce phase for deletion (5,000 governance units per invocation)
 * - Parallel processing in Reduce phase
 * - Map phase only collects and emits data (minimal governance usage)
 *
 * Required IDs (must match exactly):
 * - Script ID: customscript_sm_toolkit_delete_mr
 * - Deployment ID: customdeploy_sm_toolkit_delete_mr
 * - Parameters: custscript_sm_recordtype, custscript_sm_subsidiary,
 *   custscript_sm_externalid, custscript_sm_trandate_from, custscript_sm_trandate_to,
 *   custscript_sm_createddate_from, custscript_sm_createddate_to,
 *   custscript_sm_source
 *
 * Date filtering:
 * - Transaction Date (trandate): Only applies to transaction record types.
 *   Ignored for entities (customer, vendor) and items.
 * - Creation Date (datecreated/created): Applies to all record types.
 *   Uses "datecreated" for entities, "created" for items.
 * - Both date ranges are optional. When both are provided, AND logic is used.
 * - When no dates are provided, all records for the subsidiary are selected.
 *
 * See DEPLOYMENT_GUIDE.md for full setup instructions.
 */
define(["N/search", "N/record", "N/runtime", "N/log", "N/cache"], function (
	search,
	record,
	runtime,
	log,
	cache,
) {
	// Cache used to hand the final deleted/failed counts back to the Suitelet
	// for on-screen display. Shared (PUBLIC) so the Suitelet can read it.
	var RESULT_CACHE_NAME = "smAdminToolkit";
	var RESULT_CACHE_KEY = "lastDeleteResult";

	// Toolkit version. The Suitelet is the script that checks for updates and
	// shows the alerts; this constant exists so both files carry the same
	// version and a mismatched pair is visible in the execution log. Bump the
	// two together. See docs/RELEASE_PROCESS.md.
	var SCRIPT_VERSION = "1.0.0";

	var SCRIPT_ID = "customscript_sm_toolkit_delete_mr";

	// Parameters this script reads, by ID and the label used in
	// DEPLOYMENT_GUIDE.md §4, so errors can name exactly which one is wrong.
	// Keep in step with MR_PARAMETERS in the Suitelet, which checks that each
	// one exists before a deletion is submitted.
	var PARAMS = {
		recordType: { id: "custscript_sm_recordtype", label: "Record Type" },
		subsidiary: { id: "custscript_sm_subsidiary", label: "Subsidiary" },
		externalId: { id: "custscript_sm_externalid", label: "External ID" },
		tranDateFrom: {
			id: "custscript_sm_trandate_from",
			label: "Transaction Date From",
		},
		tranDateTo: { id: "custscript_sm_trandate_to", label: "Transaction Date To" },
		createdDateFrom: {
			id: "custscript_sm_createddate_from",
			label: "Created Date From",
		},
		createdDateTo: {
			id: "custscript_sm_createddate_to",
			label: "Created Date To",
		},
		source: { id: "custscript_sm_source", label: "Source" },
	};

	// The Suitelet always sends the source parameter: a source ID, or this value
	// when none was entered. An empty value therefore means the parameter is
	// missing on the script record, and the run stops instead of quietly
	// deleting every source's records. Keep in step with the Suitelet.
	var ALL_SOURCES = "*";
	// A source ID is the connection ID that starts each SuiteMigration External
	// ID, up to the first "__". Keep in step with the Suitelet.
	var SOURCE_ID_PATTERN = /^[A-Za-z0-9-]+(_[A-Za-z0-9-]+)*$/;
	// Most IDs to put in one "anyof" search filter.
	var ANYOF_LIMIT = 500;

	// Two journal entries can be linked (for example by a $0 payment that
	// NetSuite saved only as a link). The link blocks one direction: the entry
	// that is linked to can't be deleted until the one linking to it is gone, and
	// that one deletes normally. Reduce deletes in parallel, so the blocked entry
	// can fail only because its partner hadn't been deleted yet. Reduce reports
	// each JE that fails with this link error, and summarize retries them once
	// the rest of the run is done. Only JEs this run selected are retried,
	// nothing is edited, and other failures (closed period, permissions) aren't
	// retried, so they can't use up the retry's governance.
	var JE_FAILED_KEY = "jeFailed";
	// Governance units one retried journal entry delete needs.
	var JE_RETRY_UNITS = 30;
	// NetSuite's message when a transaction is blocked by a link to it.
	var JE_LINK_ERROR_PATTERN = /linked to by one or more transactions/i;

	/**
	 * Transaction record types — these support "trandate" filtering.
	 * Entity types (customer, vendor) and items do NOT have trandate.
	 */
	var TRANSACTION_TYPES = [
		"journalentry",
		"journalentry_sm",
		"invoice",
		"customerpayment",
		"creditmemo",
		"vendorbill",
		"vendorpayment",
		"vendorcredit",
		"check",
		"deposit",
		"cashsale",
		"creditcardcharge",
		"creditcardrefund",
		"cashexpense",
		"transfer",
		"purchaseorder",
		"cashrefund",
	];

	/**
	 * The source this run is limited to, or "" for every source.
	 * Throws if the value isn't a valid source ID, since it goes into a formula.
	 */
	function getSourceId() {
		var value = runtime
			.getCurrentScript()
			.getParameter({ name: PARAMS.source.id });
		if (value === ALL_SOURCES) {
			return "";
		}
		if (!value || !SOURCE_ID_PATTERN.test(value)) {
			throw new Error(
				"Invalid value for script parameter " +
					PARAMS.source.id +
					" (" +
					PARAMS.source.label +
					"): " +
					value,
			);
		}
		return value;
	}

	/**
	 * Search filter on whether a record belongs to a source: its External ID
	 * starts with "<source ID>__". Compares the exact prefix rather than using
	 * LIKE, where "_" is a wildcard. A blank External ID belongs to no source.
	 */
	function sourceFilter(sourceId, belongs) {
		var prefix = sourceId + "__";
		return [
			"formulatext: CASE WHEN SUBSTR({externalid}, 1, " +
				prefix.length +
				") = '" +
				prefix +
				"' THEN '1' ELSE '0' END",
			"is",
			belongs ? "1" : "0",
		];
	}

	function getInputData() {
		var scriptObj = runtime.getCurrentScript();
		var recordType = scriptObj.getParameter({ name: PARAMS.recordType.id });
		var subsidiaryId = scriptObj.getParameter({
			name: PARAMS.subsidiary.id,
		});
		var externalIdMode = scriptObj.getParameter({
			name: PARAMS.externalId.id,
		});
		var tranDateFrom = scriptObj.getParameter({
			name: PARAMS.tranDateFrom.id,
		});
		var tranDateTo = scriptObj.getParameter({ name: PARAMS.tranDateTo.id });
		var createdDateFrom = scriptObj.getParameter({
			name: PARAMS.createdDateFrom.id,
		});
		var createdDateTo = scriptObj.getParameter({
			name: PARAMS.createdDateTo.id,
		});

		// Subsidiary only exists on OneWorld accounts. Checking the feature here
		// rather than treating an empty parameter as "no filter" keeps the guard
		// intact where it matters: on OneWorld a missing subsidiary is still an
		// error, so a dropped parameter can never silently widen a deletion to
		// every subsidiary. On failure we assume OneWorld for the same reason.
		var isOneWorld = true;
		try {
			isOneWorld = runtime.isFeatureInEffect({ feature: "SUBSIDIARIES" });
		} catch (e) {
			log.error("OneWorld feature check failed - assuming OneWorld", e);
		}

		// Name every required parameter that arrived empty. getParameter()
		// returns null both when a parameter has no value and when it isn't
		// defined on this script record at all (a wrong or missing ID), so the
		// message covers both. The Suitelet always sends these, so an
		// empty one almost always means the parameter itself is missing.
		var required = [PARAMS.recordType, PARAMS.externalId, PARAMS.source];
		if (isOneWorld) {
			required.push(PARAMS.subsidiary);
		}
		var missing = required.filter(function (param) {
			return !scriptObj.getParameter({ name: param.id });
		});
		if (missing.length) {
			throw new Error(
				"Missing value for script parameter" +
					(missing.length === 1 ? "" : "s") +
					": " +
					missing
						.map(function (param) {
							return param.id + " (" + param.label + ")";
						})
						.join(", ") +
					". Check that " +
					(missing.length === 1 ? "it exists" : "they exist") +
					" on the Map/Reduce script record (" +
					SCRIPT_ID +
					") with exactly " +
					(missing.length === 1 ? "this ID" : "these IDs") +
					". See DEPLOYMENT_GUIDE.md section 4.",
			);
		}

		var sourceId = getSourceId();

		// Some types share a NetSuite record type but use externalid filters to distinguish
		var isSmJE = recordType === "journalentry_sm";
		var isCashExpense = recordType === "cashexpense";
		var isTransfer = recordType === "transfer";
		var actualRecordType = recordType;
		if (isSmJE || isTransfer) {
			actualRecordType = "journalentry";
		} else if (isCashExpense) {
			actualRecordType = "check";
		}

		var isTransaction = TRANSACTION_TYPES.indexOf(recordType) !== -1;
		var isItem = recordType === "item";

		log.audit(
			"getInputData",
			"Toolkit Version: " +
				SCRIPT_VERSION +
				", Record Type: " +
				recordType +
				", Subsidiary: " +
				subsidiaryId +
				", External ID: " +
				(externalIdMode || "N/A") +
				", Source: " +
				(sourceId || "All") +
				", Is Transaction: " +
				isTransaction +
				", Tran Date: " +
				(tranDateFrom || "N/A") +
				" to " +
				(tranDateTo || "N/A") +
				", Created Date: " +
				(createdDateFrom || "N/A") +
				" to " +
				(createdDateTo || "N/A"),
		);

		// Build filters — subsidiary only on OneWorld, where the field exists
		var filters = [];
		if (isOneWorld) {
			filters.push(["subsidiary", "anyof", subsidiaryId]);
		}

		// Transaction Date filter — only applies to transaction record types
		if (isTransaction && tranDateTo) {
			if (filters.length) { filters.push("AND"); }
			if (tranDateFrom) {
				filters.push(["trandate", "within", tranDateFrom, tranDateTo]);
			} else {
				filters.push(["trandate", "onorbefore", tranDateTo]);
			}
		}

		// Creation Date filter — applies to all record types
		// Uses "datecreated" for entities, "created" for items
		if (createdDateTo) {
			var createdField = isItem ? "created" : "datecreated";
			if (filters.length) { filters.push("AND"); }
			if (createdDateFrom) {
				filters.push([
					createdField,
					"within",
					createdDateFrom,
					createdDateTo,
				]);
			} else {
				filters.push([createdField, "onorbefore", createdDateTo]);
			}
		}

		// SuiteMigration Trial Balance push journal entries carry externalid
		// substrings sm_net / sm_rebuild / sm_manual. Direct "contains" is not
		// supported on the externalid search field, so we use an Oracle LIKE
		// expression via formulatext instead.
		// Include only these records when deleting Trial Balance push JEs;
		// exclude them when deleting regular journal entries.
		if (isSmJE) {
			if (filters.length) { filters.push("AND"); }
			filters.push([
				"formulatext: CASE WHEN ({externalid} LIKE '%sm_net%' OR {externalid} LIKE '%sm_rebuild%' OR {externalid} LIKE '%sm_manual%') THEN '1' ELSE '0' END",
				"is",
				"1",
			]);
		} else if (recordType === "journalentry") {
			if (filters.length) { filters.push("AND"); }
			filters.push([
				"formulatext: CASE WHEN ({externalid} LIKE '%sm_net%' OR {externalid} LIKE '%sm_rebuild%' OR {externalid} LIKE '%sm_manual%') THEN '0' ELSE '1' END",
				"is",
				"1",
			]);
		}

		// Cash Expenses are pushed as checks with externalid suffix "__cex_chk".
		// Include only cex_chk_ records when deleting cash expenses;
		// exclude them when deleting regular checks.
		if (isCashExpense) {
			if (filters.length) { filters.push("AND"); }
			filters.push([
				"formulatext: CASE WHEN {externalid} LIKE '%__cex_chk' THEN '1' ELSE '0' END",
				"is",
				"1",
			]);
		} else if (recordType === "check") {
			if (filters.length) { filters.push("AND"); }
			filters.push([
				"formulatext: CASE WHEN {externalid} LIKE '%__cex_chk' THEN '0' ELSE '1' END",
				"is",
				"1",
			]);
		}

		// Transfers are pushed as journal entries with externalid suffix "__trf_jrn".
		// Include only trf_jrn_ records when deleting transfers;
		// exclude them when deleting regular journal entries.
		if (isTransfer) {
			if (filters.length) { filters.push("AND"); }
			filters.push([
				"formulatext: CASE WHEN {externalid} LIKE '%__trf_jrn' THEN '1' ELSE '0' END",
				"is",
				"1",
			]);
		} else if (recordType === "journalentry") {
			if (filters.length) { filters.push("AND"); }
			filters.push([
				"formulatext: CASE WHEN {externalid} LIKE '%__trf_jrn' THEN '0' ELSE '1' END",
				"is",
				"1",
			]);
		}

		// External ID filter. Values sent by the Suitelet:
		//   "all"       -> no filter (records with or without an External ID)
		//   "populated" -> records that HAVE any External ID (not blank)
		//   "blank"     -> records with NO External ID
		//   "sm_match"  -> External ID matches the SuiteMigration format
		//                  ({org_id}__{source_id}__{prefix}_{id} with prefixes
		//                  cmp_/txn_/itm_, plus JE-specific sm_net/sm_rebuild/sm_manual).
		//                  If a new record type prefix is added to SM, update this list.
		if (externalIdMode === "sm_match") {
			if (filters.length) { filters.push("AND"); }
			filters.push([
				"formulatext: CASE WHEN REGEXP_LIKE({externalid}, '.+__.+__(cmp|txn|itm)_') OR {externalid} LIKE 'sm_net%' OR {externalid} LIKE 'sm_rebuild%' OR {externalid} LIKE 'sm_manual%' THEN '1' ELSE '0' END",
				"is",
				"1",
			]);
		} else if (externalIdMode === "populated") {
			if (filters.length) { filters.push("AND"); }
			filters.push([
				"formulatext: CASE WHEN {externalid} IS NOT NULL THEN '1' ELSE '0' END",
				"is",
				"1",
			]);
		} else if (externalIdMode === "blank") {
			if (filters.length) { filters.push("AND"); }
			filters.push([
				"formulatext: CASE WHEN {externalid} IS NULL THEN '1' ELSE '0' END",
				"is",
				"1",
			]);
		}

		// Source filter. Trial Balance push JEs (sm_net / sm_rebuild / sm_manual)
		// start with that text and carry the migration ID, not the connection ID,
		// so they never match a source and are left alone when one is chosen.
		if (sourceId) {
			if (filters.length) { filters.push("AND"); }
			filters.push(sourceFilter(sourceId, true));
		}

		var columns = isItem ? ["internalid", "type"] : ["internalid"];

		return search.create({
			type: isItem ? "item" : actualRecordType,
			filters: filters,
			columns: columns,
		});
	}

	/**
	 * Map phase - ONLY collects data and emits to reduce
	 * Minimal processing here to save governance for reduce phase
	 */
	function map(context) {
		var result = JSON.parse(context.value);
		var recordId = result.id;
		var recordType = result.recordType;

		if (!recordType || !recordId) {
			return;
		}

		var actualRecordType = recordType;

		// Handle item types
		if (recordType === "item") {
			var itemType = result.values.type;
			var itemTypeValue =
				typeof itemType === "object" ? itemType.value : itemType;
			var itemTypeMap = {
				InvtPart: record.Type.INVENTORY_ITEM,
				NonInvtPart: record.Type.NON_INVENTORY_ITEM,
				Service: record.Type.SERVICE_ITEM,
				Assembly: record.Type.ASSEMBLY_ITEM,
				Kit: record.Type.KIT_ITEM,
				Group: record.Type.ITEM_GROUP,
			};

			actualRecordType = itemTypeMap[itemTypeValue] || null;
			if (!actualRecordType) {
				return;
			}
		}

		// Emit each record to reduce phase with unique key for parallel processing
		context.write({
			key: recordId,
			value: JSON.stringify({
				id: recordId,
				type: actualRecordType,
			}),
		});
	}

	/**
	 * Reduce phase - DOES THE ACTUAL DELETION
	 * Each reduce invocation gets 5,000 governance units
	 * Runs in parallel for better performance
	 */
	function reduce(context) {
		var key = context.key;
		var values = context.values;

		if (!values || values.length === 0) {
			return;
		}

		var data = JSON.parse(values[0]);
		var recordId = data.id;
		var recordType = data.type;

		var deletedCount = 0;
		var failedCount = 0;

		try {
			if (recordType === "customer") {
				var sourceId = getSourceId();

				// Step 1: Collect ALL descendants first (children, grandchildren, etc.)
				var allDescendants = collectAllDescendants(recordId, !!sourceId);

				// With a source chosen, leave the whole customer alone if anything
				// under it isn't from that source. This runs before any change.
				// Its sub-customers from the source that match the filters are
				// still deleted, by their own reduce call.
				var otherSource = sourceId
					? findOtherSource([recordId].concat(allDescendants), sourceId)
					: null;
				if (otherSource) {
					log.audit(
						"Customer Skipped",
						"ID: " +
							recordId +
							", has a " +
							otherSource.label +
							" (ID: " +
							otherSource.id +
							") that isn't from source " +
							sourceId,
					);
					context.write({
						key: "result",
						value: JSON.stringify({ deleted: 0, failed: 0, skipped: 1 }),
					});
					return;
				}

				// Step 2: Delete from deepest level up (grandchildren first, then children)
				for (var i = allDescendants.length - 1; i >= 0; i--) {
					var descendantId = allDescendants[i];
					var result = deleteCustomerSafely(descendantId, sourceId);
					if (result) {
						deletedCount++;
					} else {
						failedCount++;
					}
				}

				// Step 3: Delete contacts for main customer
				deleteLinkedRecords("contact", "company", recordId, sourceId);

				// Step 4: Clear relationships for main customer
				clearCustomerRelationships(recordId);
			}

			// Delete the main record
			record.delete({ type: recordType, id: recordId });
			deletedCount++;

			context.write({
				key: "result",
				value: JSON.stringify({
					deleted: deletedCount,
					failed: failedCount,
				}),
			});
		} catch (error) {
			log.error(
				"Delete Failed",
				"ID: " + recordId + ", Error: " + error.name + ": " + error.message,
			);
			failedCount++;
			context.write({
				key: "result",
				value: JSON.stringify({
					deleted: deletedCount,
					failed: failedCount,
				}),
			});
			// Summarize retries JEs blocked by a link once the rest of the run is done.
			if (
				recordType === "journalentry" &&
				JE_LINK_ERROR_PATTERN.test(String(error.message))
			) {
				context.write({ key: JE_FAILED_KEY, value: String(recordId) });
			}
		}
	}

	/**
	 * Collect ALL descendants of a customer (children, grandchildren, great-grandchildren, etc.)
	 * Returns array of IDs ordered by hierarchy level (parents before children)
	 * With strict, a failed search throws instead of returning a partial list.
	 */
	function collectAllDescendants(customerId, strict) {
		var allDescendants = [];
		var queue = [customerId];
		var visited = {};
		visited[customerId] = true;

		while (queue.length > 0) {
			var currentId = queue.shift();

			try {
				var childSearch = search.create({
					type: "customer",
					filters: [["parent", "anyof", currentId]],
					columns: ["internalid"],
				});

				childSearch.run().each(function (result) {
					var childId = result.getValue("internalid");
					if (!visited[childId]) {
						visited[childId] = true;
						allDescendants.push(childId);
						queue.push(childId);
					}
					return true;
				});
			} catch (e) {
				if (strict) {
					throw e;
				}
				// Continue if search fails
			}
		}

		return allDescendants;
	}

	/**
	 * Find a sub-customer or contact of these customers that doesn't belong to
	 * the source. The first ID is the customer being deleted, the rest are its
	 * descendants. Returns { label, id }, or null if everything belongs.
	 * Search errors are thrown, so a failed check never lets a delete through.
	 */
	function findOtherSource(customerIds, sourceId) {
		return (
			findNotFromSource(
				"customer",
				"internalid",
				customerIds.slice(1),
				sourceId,
				"sub-customer",
			) ||
			findNotFromSource("contact", "company", customerIds, sourceId, "contact")
		);
	}

	function findNotFromSource(recordType, fieldId, ids, sourceId, label) {
		var found = null;
		for (var i = 0; i < ids.length && !found; i += ANYOF_LIMIT) {
			search
				.create({
					type: recordType,
					filters: [
						[fieldId, "anyof", ids.slice(i, i + ANYOF_LIMIT)],
						"AND",
						sourceFilter(sourceId, false),
					],
					columns: ["internalid"],
				})
				.run()
				.each(function (result) {
					found = { label: label, id: result.getValue("internalid") };
					return false;
				});
		}
		return found;
	}

	/**
	 * Safely delete a customer - handles contacts and relationships first
	 * Returns true if deleted, false if failed
	 */
	function deleteCustomerSafely(customerId, sourceId) {
		try {
			// Delete contacts first
			deleteLinkedRecords("contact", "company", customerId, sourceId);

			// Clear relationships
			clearCustomerRelationships(customerId);

			// Delete the customer
			record.delete({ type: "customer", id: customerId });
			return true;
		} catch (e) {
			log.error(
				"Failed to delete subcustomer",
				"ID: " + customerId + ", Error: " + e.message,
			);
			return false;
		}
	}

	/**
	 * Clear vendor/employee/subsidiary relationships that block deletion
	 */
	function clearCustomerRelationships(customerId) {
		try {
			var custRec = record.load({
				type: record.Type.CUSTOMER,
				id: customerId,
				isDynamic: true,
			});

			var needsSave = false;

			if (custRec.getValue({ fieldId: "representingsubsidiary" })) {
				custRec.setValue({
					fieldId: "representingsubsidiary",
					value: "",
				});
				needsSave = true;
			}
			if (custRec.getValue({ fieldId: "isvendor" })) {
				custRec.setValue({ fieldId: "isvendor", value: false });
				needsSave = true;
			}
			if (custRec.getValue({ fieldId: "isemployee" })) {
				custRec.setValue({ fieldId: "isemployee", value: false });
				needsSave = true;
			}

			if (needsSave) {
				custRec.save({ ignoreMandatoryFields: true });
			}
		} catch (e) {
			// Continue even if clearing relationships fails
		}
	}

	/**
	 * Delete all records linked to a parent entity, or with a source, only the
	 * ones that belong to it
	 */
	function deleteLinkedRecords(recordType, fieldId, parentId, sourceId) {
		try {
			var filters = [[fieldId, "anyof", parentId]];
			if (sourceId) {
				filters.push("AND", sourceFilter(sourceId, true));
			}
			var linkedSearch = search.create({
				type: recordType,
				filters: filters,
				columns: ["internalid"],
			});

			linkedSearch.run().each(function (result) {
				try {
					var id = result.getValue("internalid");
					record.delete({ type: recordType, id: id });
				} catch (e) {
					// Continue with next record
				}
				return true;
			});
		} catch (e) {
			// Continue if search fails
		}
	}

	/**
	 * Retry deleting this run's failed journal entries, pass after pass while
	 * each pass deletes at least one. Returns how many were deleted.
	 */
	function retryFailedJournals(failedIds) {
		var remaining = failedIds.slice();
		var deleted = 0;
		var progress = true;
		var outOfUnits = false;

		while (remaining.length && progress && !outOfUnits) {
			var stillFailing = [];
			for (var i = 0; i < remaining.length; i++) {
				if (runtime.getCurrentScript().getRemainingUsage() < JE_RETRY_UNITS) {
					outOfUnits = true;
					stillFailing = stillFailing.concat(remaining.slice(i));
					break;
				}
				try {
					record.delete({ type: record.Type.JOURNAL_ENTRY, id: remaining[i] });
					deleted++;
					log.audit("JE Retry Deleted", "ID: " + remaining[i]);
				} catch (e) {
					if (e.name === "RCRD_DSNT_EXIST") {
						// Already gone, e.g. deleted by an earlier attempt of a
						// restarted summarize. Count it so the totals stay right.
						deleted++;
						log.audit("JE Retry Already Deleted", "ID: " + remaining[i]);
					} else {
						stillFailing.push(remaining[i]);
					}
				}
			}
			progress = stillFailing.length < remaining.length;
			remaining = stillFailing;
		}

		if (outOfUnits) {
			log.audit(
				"JE Retry Stopped",
				"Out of governance with " + remaining.length +
					" failed journal entr(ies) not retried. Run the deletion again to finish them.",
			);
		}
		return deleted;
	}

	function summarize(summary) {
		var totalDeleted = 0;
		var totalFailed = 0;
		var totalSkipped = 0;
		var failedJournalIds = [];

		if (summary.isRestarted) {
			log.audit(
				"Summarize Restarted",
				"JEs the earlier attempt already retried and deleted are counted as deleted.",
			);
		}

		summary.output.iterator().each(function (key, value) {
			if (key === "result") {
				try {
					var data = JSON.parse(value);
					totalDeleted += data.deleted || 0;
					totalFailed += data.failed || 0;
					totalSkipped += data.skipped || 0;
				} catch (e) {
					// Skip invalid data
				}
			} else if (key === JE_FAILED_KEY) {
				failedJournalIds.push(String(value));
			}
			return true;
		});

		var retried = retryFailedJournals(failedJournalIds);
		totalDeleted += retried;
		totalFailed -= retried;

		summary.mapSummary.errors.iterator().each(function (key, error) {
			log.error("Map Error", error);
			return true;
		});

		summary.reduceSummary.errors.iterator().each(function (key, error) {
			log.error("Reduce Error", error);
			return true;
		});

		log.audit(
			"Summary",
			"Deleted: " +
				totalDeleted +
				", Failed: " +
				totalFailed +
				", Skipped: " +
				totalSkipped +
				", Deleted on JE Retry: " +
				retried,
		);

		// Publish the counts so the Suitelet can display them on completion.
		// Best-effort: if the cache write fails, the UI simply falls back to
		// "see log for counts" — it never affects the deletion itself.
		try {
			var resultCache = cache.getCache({
				name: RESULT_CACHE_NAME,
				scope: cache.Scope.PUBLIC,
			});
			resultCache.put({
				key: RESULT_CACHE_KEY,
				value: JSON.stringify({
					deleted: totalDeleted,
					failed: totalFailed,
					skipped: totalSkipped,
				}),
				ttl: 3600,
			});
		} catch (e) {
			log.error("Result cache write failed", e);
		}
	}

	return {
		getInputData: getInputData,
		map: map,
		reduce: reduce,
		summarize: summarize,
	};
});
