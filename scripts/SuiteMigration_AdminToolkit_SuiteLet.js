/**
 * @NApiVersion 2.1
 * @NScriptType Suitelet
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
 * Suitelet to delete records by subsidiary and record type.
 * Triggers a Map/Reduce script to perform bulk deletion.
 *
 * This Suitelet calls the Map/Reduce script (SuiteMigration_AdminToolkit_MapReduce.js).
 *
 * Required IDs for Map/Reduce (must match exactly):
 * - Script ID: customscript_sm_toolkit_delete_mr
 * - Deployment ID: customdeploy_sm_toolkit_delete_mr
 * - Parameters: custscript_sm_recordtype, custscript_sm_subsidiary,
 *   custscript_sm_externalid, custscript_sm_trandate_from, custscript_sm_trandate_to,
 *   custscript_sm_createddate_from, custscript_sm_createddate_to,
 *   custscript_sm_source
 *
 * See DEPLOYMENT_GUIDE.md for full setup instructions.
 */
define([
	"N/ui/serverWidget",
	"N/task",
	"N/log",
	"N/search",
	"N/url",
	"N/runtime",
	"N/format",
	"N/cache",
	"N/https",
	"N/record",
], function (
	serverWidget,
	task,
	log,
	search,
	url,
	runtime,
	format,
	cache,
	https,
	record,
) {
	// Cache used to read back the final deleted/failed counts written by the
	// Map/Reduce script, so we can display them when the job completes.
	var RESULT_CACHE_NAME = "smAdminToolkit";
	var RESULT_CACHE_KEY = "lastDeleteResult";

	// The Map/Reduce this Suitelet submits. The customer creates these records
	// by hand, so the IDs must match DEPLOYMENT_GUIDE.md §11 exactly.
	var MR_SCRIPT_ID = "customscript_sm_toolkit_delete_mr";
	var MR_DEPLOYMENT_ID = "customdeploy_sm_toolkit_delete_mr";

	// Every parameter the Map/Reduce reads. NetSuite cannot create these for the
	// customer, so on load we check each one exists and name any that don't.
	// When a release adds a parameter, add it here AND to the same list in the
	// Map/Reduce script. Labels match DEPLOYMENT_GUIDE.md §4.
	var MR_PARAMETERS = [
		{ id: "custscript_sm_recordtype", label: "Record Type" },
		{ id: "custscript_sm_subsidiary", label: "Subsidiary" },
		{ id: "custscript_sm_externalid", label: "External ID" },
		{ id: "custscript_sm_trandate_from", label: "Transaction Date From" },
		{ id: "custscript_sm_trandate_to", label: "Transaction Date To" },
		{ id: "custscript_sm_createddate_from", label: "Created Date From" },
		{ id: "custscript_sm_createddate_to", label: "Created Date To" },
		{ id: "custscript_sm_source", label: "Source" },
	];

	// Sent as the source when none was entered, so an empty value always means
	// something was lost on the way, never "every source". Keep in step with the
	// Map/Reduce.
	var ALL_SOURCES = "*";
	// A source ID is the connection ID that starts each SuiteMigration External
	// ID, up to the first "__". Keep in step with the Map/Reduce.
	var SOURCE_ID_PATTERN = /^[A-Za-z0-9-]+(_[A-Za-z0-9-]+)*$/;
	var SOURCE_ID_ERROR =
		"The Source ID is not valid. Enter only the part of the External ID before the first double underscore (__).";
	var SOURCE_BLANK_ERROR =
		"A Source ID can't be combined with the Blank External ID option, because records with no External ID don't belong to a source.";

	// About tab content (styles + markup). Kept inline so the toolkit stays a
	// single Suitelet file — fewer files to upload and upgrade in NetSuite.
		var aboutContent = {
			styles:
				".sm-about { max-width:760px; padding:16px 2px 14px; font-size:13px; line-height:1.55; }" +
				".sm-about h2 { margin:0 0 10px; font-size:20px; color:#2b3a4a; }" +
			".sm-about h3 { margin:20px 0 6px; font-size:15px; color:#2b3a4a; }" +
			".sm-about p { margin:0 0 10px; }" +
			".sm-about-tagline { font-size:15px; font-weight:600; margin:0 0 12px; }" +
			".sm-about-list { margin:6px 0; padding-left:20px; }" +
			".sm-about-list li { margin-bottom:7px; }" +
			".sm-about-links { margin:6px 0; padding-left:20px; }" +
			".sm-about-links li { margin-bottom:6px; }" +
			".sm-about-links a { color:#1565c0; font-weight:600; text-decoration:none; }" +
			".sm-about-links a:hover { text-decoration:underline; }" +
			"",
		html:
			'<div class="sm-about">' +
			"<h2>SuiteMigration</h2>" +
			'<p class="sm-about-tagline">Migration without the migraine &mdash; NetSuite migrations that don\'t drag on for months.</p>' +
			"<p>SuiteMigration gives your NetSuite practice the tools to migrate data from " +
			"<b>QuickBooks</b> and <b>Xero</b> &mdash; accurately, auditably, and in a fraction of the " +
			"time. No more spreadsheets or manual trial-balance detective work.</p>" +
			"<h3>Key features</h3>" +
			'<ul class="sm-about-list">' +
			"<li><b>Painless &amp; rapid</b> &mdash; complete migrations in a fraction of the time, " +
			"eliminating manual work and spreadsheets.</li>" +
			"<li><b>Automated data mapping</b> &mdash; AI-assisted mapping matches fields instantly " +
			"between systems, with no VLOOKUPs or spreadsheet juggling.</li>" +
			"<li><b>Migration Readiness Audit</b> &mdash; surfaces records that would fail NetSuite " +
			"validation before the migration starts, with a white-labeled report of the findings.</li>" +
			"<li><b>Trial balance audit reports</b> &mdash; your NetSuite trial balance is checked " +
			"period-by-period against the source, so your books match to the penny.</li>" +
			"<li><b>Line-item audit reports</b> &mdash; every customer, vendor, bill, invoice, and payment " +
			"is individually verified against the source, so nothing slips through unnoticed.</li>" +
			"<li><b>Zero downtime</b> &mdash; multiple sandbox dry-run migrations validate everything " +
			"before go-live, preventing business interruption.</li>" +
			"<li><b>Progress tracking &amp; error resolution</b> &mdash; monitor migration milestones in " +
			"real time and resolve mismatches through guided suggestions.</li>" +
			"</ul>" +
			"<h3>Enterprise-grade security</h3>" +
			'<ul class="sm-about-list">' +
			"<li><b>Encrypted data transfers</b> &mdash; client data moves through fully encrypted " +
			"channels with end-to-end protection.</li>" +
			"<li><b>MFA &amp; audit logging</b> &mdash; multi-factor authentication on every login, and " +
			"every mapping change, push, error, and retry is logged.</li>" +
			"<li><b>Complete data integrity</b> &mdash; full historical transaction migration with " +
			"accuracy and zero data loss.</li>" +
			"</ul>" +
			"<h3>For NetSuite consultants</h3>" +
			"<p>Offer your clients full historical transaction migration &mdash; a capability many " +
			"consultants can't match &mdash; complete more projects in the same amount of time, and " +
			"cut implementation time dramatically.</p>" +
			"<h3>About this toolkit</h3>" +
			"<p>The <b>SuiteMigration Admin Toolkit</b> is a free utility for NetSuite Administrators " +
			"and Consultants. It performs bulk cleanup and data resets &mdash; useful when you need to " +
			"re-run a migration, clear down a Sandbox, or remove test data from an account.</p>" +
			"<p>Deletions performed by this tool are permanent and cannot be undone &mdash; a confirmation " +
			"summary is shown for you to review before anything is deleted.</p>" +
			"<h3>Learn more</h3>" +
			'<ul class="sm-about-links">' +
			'<li><a href="https://suitemigration.com/" target="_blank" rel="noopener noreferrer">SuiteMigration website</a>' +
			" &mdash; product overview</li>" +
			'<li><a href="https://suitemigration.com/how-it-works/" target="_blank" rel="noopener noreferrer">How It Works</a>' +
			" &mdash; the full migration journey, step by step</li>" +
			'<li><a href="https://suitemigration.com/contact/" target="_blank" rel="noopener noreferrer">Contact Us</a>' +
			" &mdash; book a demo or a free consultation</li>" +
			'<li><a href="https://github.com/Uranus-io/suitemigration-admin-toolkit" target="_blank" rel="noopener noreferrer">Toolkit source on GitHub</a>' +
			" &mdash; scripts, deployment guide and release notes</li>" +
			'<li><a href="https://github.com/Uranus-io/suitemigration-admin-toolkit/blob/main/LICENSE" target="_blank" rel="noopener noreferrer">SuiteMigration Free Utility License</a>' +
			" &mdash; the licence terms this toolkit is provided under</li>" +
				"</ul></div>",
		};

		var toolkitContactEmail = "support@suitemigration.com";
		var toolkitGithubUrl =
			"https://github.com/Uranus-io/suitemigration-admin-toolkit";

		var featureRequestsContent = {
			styles:
				".sm-info-tab { max-width:760px; padding:16px 2px 14px; font-size:13px; line-height:1.55; }" +
				".sm-info-tab h2 { margin:0 0 10px; font-size:20px; color:#2b3a4a; }" +
				".sm-info-tab h3 { margin:20px 0 6px; font-size:15px; color:#2b3a4a; }" +
				".sm-info-tab p { margin:0 0 10px; }" +
				".sm-info-tab ul { margin:6px 0; padding-left:20px; }" +
				".sm-info-tab li { margin-bottom:7px; }" +
				".sm-info-tab a { color:#1565c0; font-weight:600; text-decoration:none; }" +
				".sm-info-tab a:hover { text-decoration:underline; }" +
				"",
			html:
				'<div class="sm-info-tab">' +
				"<h2>Feature Requests</h2>" +
				"<p>If you have a suggestion, improvement, or new feature for the SuiteMigration Admin Toolkit, you can submit it through GitHub or email.</p>" +
				"<h3>GitHub</h3>" +
				"<ul>" +
				'<li><a href="' +
				toolkitGithubUrl +
				'" target="_blank" rel="noopener noreferrer"><b>Review the Toolkit:</b></a> View the repository, source code, and documentation.</li>' +
				'<li><a href="' +
				toolkitGithubUrl +
				'/pulls" target="_blank" rel="noopener noreferrer"><b>Submit a Pull Request:</b></a> Add proposed changes through GitHub.</li>' +
				"</ul>" +
				"<h3>Email</h3>" +
				"<p>To submit a feature request by email, contact the SuiteMigration team at:</p>" +
				"<p><b>" +
				'<a href="mailto:' +
				toolkitContactEmail +
				'?subject=SuiteMigration%20Admin%20Toolkit%20Feature%20Request">' +
				toolkitContactEmail +
				"</a></b></p>" +
				"</div>",
		};

		var supportContent = {
			html:
				'<div class="sm-info-tab">' +
				"<h2>Support</h2>" +
				"<p>For help with setup, usage, or troubleshooting, contact SuiteMigration Support.</p>" +
				"<p><b>Support:</b> " +
				'<a href="mailto:' +
				toolkitContactEmail +
				'?subject=SuiteMigration%20Admin%20Toolkit%20Support">' +
				toolkitContactEmail +
				"</a></p>" +
				"</div>",
		};


	// --- Update notifications -------------------------------------------------
	// The toolkit runs inside each customer's own NetSuite account, so a release
	// only reaches them if the installed script tells them it exists. On render
	// we compare SCRIPT_VERSION against a manifest published with each release
	// and pick an alert whose loudness matches how much the release matters.
	//
	// Bump SCRIPT_VERSION in this file and in the Map/Reduce script together,
	// then tag the release and update the published manifest. See
	// docs/RELEASE_PROCESS.md.
	var SCRIPT_VERSION = "1.0.0";

	// Manifest published alongside each release. Shape:
	//   {
	//     "latestVersion": "1.2.0",
	//     "minimumVersion": "1.1.0",
	//     "releaseUrl": "https://.../releases/latest",
	//     "summary": "One line describing the release."
	//   }
	// minimumVersion is what lets us escalate a release after it has shipped:
	// raise the floor and every account below it starts seeing the important
	// alert, with nobody re-uploading a script.
	// Served straight from the public repo, so publishing a manifest change is
	// just merging version.json to main. No hosting to stand up and no deploy
	// step that can be forgotten. Read from main (not a tag) so the manifest
	// always reflects the newest published release.
	var UPDATE_MANIFEST_URL =
		"https://raw.githubusercontent.com/Uranus-io/suitemigration-admin-toolkit/main/version.json";

	// Cached so we call out a couple of times a day per account rather than on
	// every page load. NetSuite caps cache TTL at 24 hours.
	var UPDATE_CACHE_NAME = "smAdminToolkitUpdates";
	var UPDATE_CACHE_KEY = "versionManifest";
	var UPDATE_CACHE_TTL_SECONDS = 21600; // 6 hours

	// Alert levels, in ascending loudness.
	var UPDATE_LEVEL_NONE = "none"; // nothing newer, or patch-only: stay quiet
	var UPDATE_LEVEL_NOTICE = "notice"; // improvement: soft notice, Updates tab
	var UPDATE_LEVEL_IMPORTANT = "important"; // below the floor: alert up front

	/**
	 * Escape text that came from the manifest before it goes into the page.
	 * The manifest is ours, but it is still fetched over the network and we
	 * render it as HTML.
	 */
	function escapeHtml(value) {
		return String(value === null || value === undefined ? "" : value)
			.replace(/&/g, "&amp;")
			.replace(/</g, "&lt;")
			.replace(/>/g, "&gt;")
			.replace(/"/g, "&quot;")
			.replace(/'/g, "&#39;");
	}

	/**
	 * Parse "1.2.3" (or "v1.2.3") into [1, 2, 3]. Missing trailing parts count
	 * as zero, so "1.2" reads as 1.2.0. Returns null for anything we can't read,
	 * which every caller treats as "say nothing".
	 */
	function parseVersion(value) {
		if (!value || typeof value !== "string") {
			return null;
		}
		var parts = value.replace(/^v/i, "").trim().split(".");
		if (parts.length < 2) {
			return null;
		}
		var numbers = [];
		for (var i = 0; i < 3; i++) {
			// Drop any pre-release suffix so "1.2.3-beta" still reads as 1.2.3.
			var part = String(parts[i] === undefined ? "0" : parts[i]).split(
				"-",
			)[0];
			if (!/^\d+$/.test(part)) {
				return null;
			}
			numbers.push(parseInt(part, 10));
		}
		return numbers;
	}

	/** -1 when a is older than b, 0 when equal, 1 when a is newer. */
	function compareVersions(a, b) {
		for (var i = 0; i < 3; i++) {
			if (a[i] < b[i]) {
				return -1;
			}
			if (a[i] > b[i]) {
				return 1;
			}
		}
		return 0;
	}

	/**
	 * Read the published manifest, cached per account. Returns the parsed
	 * object, or null when the call failed, timed out, or came back as
	 * something we can't parse. Every failure path here is deliberately silent:
	 * a version check is never a reason to interrupt someone's deletion run.
	 */
	function fetchUpdateManifest() {
		try {
			var updateCache = cache.getCache({
				name: UPDATE_CACHE_NAME,
				scope: cache.Scope.PUBLIC,
			});
			// A failed call caches an empty string too, so an outage costs one
			// callout per TTL window instead of one per page load.
			var raw = updateCache.get({
				key: UPDATE_CACHE_KEY,
				loader: function () {
					var response = https.get({ url: UPDATE_MANIFEST_URL });
					if (!response || response.code !== 200) {
						return "";
					}
					return response.body || "";
				},
				ttl: UPDATE_CACHE_TTL_SECONDS,
			});
			if (!raw) {
				return null;
			}
			return JSON.parse(raw);
		} catch (e) {
			log.debug({
				title: "Update check skipped",
				details: e.message,
			});
			return null;
		}
	}

	/**
	 * Work out what, if anything, to tell the user about updates.
	 * Returns { level, currentVersion, latestVersion, releaseUrl, summary,
	 * checked } — `checked` is false when we couldn't reach the manifest, which
	 * the Updates tab reports differently from "you are up to date".
	 */
	function getUpdateStatus() {
		var status = {
			level: UPDATE_LEVEL_NONE,
			currentVersion: SCRIPT_VERSION,
			latestVersion: null,
			releaseUrl: toolkitGithubUrl + "/releases/latest",
			summary: "",
			checked: false,
		};

		// This runs on every render, so it must never be the reason the page
		// fails to load. A broken version check costs an alert; a thrown error
		// here would cost the admin the whole toolkit.
		try {
			var current = parseVersion(SCRIPT_VERSION);
			if (!current) {
				return status;
			}

			var manifest = fetchUpdateManifest();
			if (!manifest) {
				return status;
			}

			var latest = parseVersion(manifest.latestVersion);
			if (!latest) {
				return status;
			}

			status.checked = true;
			status.latestVersion = manifest.latestVersion;
			if (manifest.releaseUrl) {
				status.releaseUrl = manifest.releaseUrl;
			}
			if (manifest.summary) {
				status.summary = manifest.summary;
			}

			// Only speak up when the published release is genuinely ahead of
			// us. An account running a newer build than the manifest — a
			// pre-release or a local edit — is left alone rather than told to
			// update backwards.
			if (compareVersions(current, latest) >= 0) {
				return status;
			}

			// Below the floor the publisher set: a security fix, or something
			// we want everyone on.
			var minimum = parseVersion(manifest.minimumVersion);
			if (minimum && compareVersions(current, minimum) < 0) {
				status.level = UPDATE_LEVEL_IMPORTANT;
				return status;
			}

			// A patch-only gap (1.2.0 to 1.2.1) is a typo or a small tweak and
			// is not worth interrupting anyone over. Anything larger earns the
			// notice.
			if (current[0] === latest[0] && current[1] === latest[1]) {
				return status;
			}

			status.level = UPDATE_LEVEL_NOTICE;
			return status;
		} catch (e) {
			log.debug({
				title: "Update check skipped",
				details: e.message,
			});
			// Discard anything half-assigned above so the caller can't render a
			// partial alert built from a manifest we failed to read.
			status.level = UPDATE_LEVEL_NONE;
			status.checked = false;
			return status;
		}
	}

	// Styles for the shared alert banner (buildAlertHtml) and the Updates tab.
	// The warning tone borrows the amber the toolkit already uses for
	// destructive-action warnings; the error tone is for setup problems that
	// stop deletion. The soft notice is a muted yellow that reads as
	// information rather than a warning.
	var updateStyles =
		".sm-alert { display:flex; gap:12px; align-items:flex-start; width:1000px; max-width:100%; box-sizing:border-box; margin:16px 0 0; padding:12px 16px; background:#fff4e5; border:1px solid #ffb74d; border-radius:6px; font-size:13px; line-height:1.55; color:#5a3000; }" +
		".sm-alert-icon { font-size:18px; line-height:1.3; color:#ef6c00; }" +
		".sm-alert-title { font-weight:700; font-size:14px; margin-bottom:4px; }" +
		".sm-alert p { margin:0 0 6px; }" +
		".sm-alert p:last-child { margin-bottom:0; }" +
		".sm-alert ul { margin:0 0 6px; padding-left:20px; }" +
		".sm-alert li { margin-bottom:2px; }" +
		".sm-alert code { font-family:Menlo,Consolas,monospace; font-size:12px; background:rgba(0,0,0,0.06); padding:0 4px; border-radius:3px; }" +
		".sm-alert a { color:#b34700; font-weight:600; text-decoration:underline; }" +
		".sm-alert-error { background:#fdecea; border-color:#ef9a9a; color:#611a15; }" +
		".sm-alert-error .sm-alert-icon { color:#d32f2f; }" +
		".sm-alert-error a { color:#b71c1c; }" +
		".sm-update-notice { margin:4px 0 10px; padding:12px 14px; background:#fffbe6; border:1px solid #ece0a8; border-radius:6px; color:#5c4a00; }" +
		".sm-update-notice-title { font-weight:700; margin-bottom:4px; }" +
		".sm-update-notice p { margin:0; }" +
		".sm-update-notice-important { background:#fff4e5; border-color:#ffb74d; color:#5a3000; }" +
		".sm-update-current { color:#4a5866; }" +
		".sm-update-ok { color:#2e7d32; font-weight:600; }" +
		".sm-update-unknown { color:#6b7684; }" +
		"";

	/**
	 * Shared alert banner, shown at the top of the Delete Records tab. Used by
	 * the update alert (SM-1578) and the missing-parameter check, and meant for
	 * any future alert that belongs there.
	 *
	 * opts:
	 *   tone        "warning" (amber, default) or "error" (red)
	 *   title       HTML for the bold first line
	 *   paragraphs  array of HTML strings, rendered before the list
	 *   items       array of HTML strings, rendered as a bulleted list
	 *   footer      array of HTML strings, rendered after the list
	 *
	 * All values are inserted as HTML: callers must escapeHtml() anything that
	 * did not come from this file.
	 */
	function buildAlertHtml(opts) {
		var toPs = function (list) {
			return (list || [])
				.map(function (p) {
					return "<p>" + p + "</p>";
				})
				.join("");
		};
		var items = opts.items || [];
		return (
			'<div class="sm-alert' +
			(opts.tone === "error" ? " sm-alert-error" : "") +
			'">' +
			'<span class="sm-alert-icon">&#9888;</span>' +
			"<div>" +
			'<div class="sm-alert-title">' +
			opts.title +
			"</div>" +
			toPs(opts.paragraphs) +
			(items.length
				? "<ul>" +
					items
						.map(function (item) {
							return "<li>" + item + "</li>";
						})
						.join("") +
					"</ul>"
				: "") +
			toPs(opts.footer) +
			"</div></div>"
		);
	}

	/**
	 * The loud alert, shown at the top of the Delete Records tab when the
	 * running version is below the floor set in the manifest. It is a notice,
	 * not a gate: nothing on the page is blocked or disabled.
	 */
	function buildImportantAlertHtml(status) {
		return buildAlertHtml({
			tone: "warning",
			title:
				"Update recommended &mdash; version " +
				escapeHtml(status.latestVersion) +
				" is available",
			paragraphs: [
				"You are running version " +
					escapeHtml(status.currentVersion) +
					". This release contains changes we recommend every account picks up." +
					(status.summary ? " " + escapeHtml(status.summary) : ""),
				'<a href="' +
					escapeHtml(status.releaseUrl) +
					'" target="_blank" rel="noopener noreferrer">Get the latest version</a>' +
					" &mdash; you can keep using the toolkit in the meantime.",
			],
		});
	}

	// --- Map/Reduce parameter check -------------------------------------------
	// A parameter's runtime value can't tell "not defined on the script record"
	// apart from "defined but empty": getParameter() returns null for both. So
	// we read the definitions instead. Every parameter defined on a script
	// appears as a field on each of its deployment records, so loading the
	// deployment and asking for each field answers it directly: null means the
	// parameter doesn't exist (or has a different ID), a field means it does,
	// whatever its value.

	/**
	 * Check that every parameter in MR_PARAMETERS exists on the Map/Reduce.
	 * Returns { checked, deploymentFound, missing: [{ id, label }] }.
	 *
	 * Like the update check, this must never break the page: any error (for
	 * example a role without permission to view script deployments) is logged
	 * and returns checked: false, which callers treat as "say nothing, block
	 * nothing".
	 */
	function checkMapReduceParameters() {
		var status = { checked: false, deploymentFound: false, missing: [] };
		try {
			var deploymentInternalId = null;
			search
				.create({
					type: search.Type.SCRIPT_DEPLOYMENT,
					filters: [["scriptid", "is", MR_DEPLOYMENT_ID]],
					columns: ["internalid"],
				})
				.run()
				.each(function (result) {
					deploymentInternalId = result.id;
					return false;
				});

			if (!deploymentInternalId) {
				// Definitive: the deployment doesn't exist under this ID, so the
				// task can't be submitted either. Reported, but not a parameter
				// problem.
				status.checked = true;
				return status;
			}
			status.deploymentFound = true;

			var deployment = record.load({
				type: record.Type.SCRIPT_DEPLOYMENT,
				id: deploymentInternalId,
			});
			MR_PARAMETERS.forEach(function (param) {
				if (!deployment.getField({ fieldId: param.id })) {
					status.missing.push(param);
				}
			});
			status.checked = true;

			if (status.missing.length) {
				log.audit(
					"Map/Reduce parameters missing",
					status.missing
						.map(function (p) {
							return p.id;
						})
						.join(", "),
				);
			}
		} catch (e) {
			log.error("Map/Reduce parameter check skipped", e);
			status.checked = false;
			status.missing = [];
		}
		return status;
	}

	/**
	 * "Label: custscript_sm_x (enter _sm_x)" — one line per missing parameter.
	 * The "enter" form is what goes in the ID box, since NetSuite adds the
	 * custscript prefix itself.
	 */
	function describeMissingParameters(missing) {
		return missing.map(function (p) {
			return (
				"<b>" +
				escapeHtml(p.label) +
				"</b>: <code>" +
				escapeHtml(p.id) +
				"</code> (enter <code>" +
				escapeHtml(p.id.replace(/^custscript/, "")) +
				"</code> as the ID)"
			);
		});
	}

	var PARAMETERS_GUIDE_URL =
		toolkitGithubUrl +
		"/blob/main/docs/DEPLOYMENT_GUIDE.md#4-add-script-parameters";

	/**
	 * Banner for a failed parameter check, or "" when there is nothing to say.
	 */
	function buildParameterAlertHtml(paramStatus) {
		if (!paramStatus.checked) {
			return "";
		}
		if (!paramStatus.deploymentFound) {
			return buildAlertHtml({
				tone: "error",
				title: "Map/Reduce deployment not found",
				paragraphs: [
					"No script deployment with the ID <code>" +
						escapeHtml(MR_DEPLOYMENT_ID) +
						"</code> exists, so deletions can't be started. Check the Map/Reduce " +
						"script and deployment IDs against the deployment guide (&sect;11 Required IDs Reference).",
				],
			});
		}
		if (!paramStatus.missing.length) {
			return "";
		}
		var count = paramStatus.missing.length;
		return buildAlertHtml({
			tone: "error",
			title:
				"Deletion is disabled &mdash; " +
				count +
				" Map/Reduce script parameter" +
				(count === 1 ? " is" : "s are") +
				" missing",
			paragraphs: [
				"The Map/Reduce script (<code>" +
					escapeHtml(MR_SCRIPT_ID) +
					"</code>) has no parameter with " +
					(count === 1 ? "this ID" : "these IDs") +
					":",
			],
			items: describeMissingParameters(paramStatus.missing),
			footer: [
				"Add " +
					(count === 1 ? "it" : "them") +
					" on the script record's <b>Parameters</b> subtab as <b>Free-Form Text</b>, " +
					"then reload this page. If a parameter exists under a slightly different ID, " +
					"correct the ID instead. This usually happens after an update that added a new parameter.",
				'<a href="' +
					escapeHtml(PARAMETERS_GUIDE_URL) +
					'" target="_blank" rel="noopener noreferrer">Deployment guide: Add Script Parameters</a>',
			],
		});
	}

	/**
	 * Contents of the Updates tab. Always rendered, so there is one predictable
	 * place to look up which version this account is on, whether or not there
	 * is anything new to report.
	 */
	function buildUpdatesTabHtml(status) {
		var html =
			'<div class="sm-info-tab">' +
			"<h2>Updates</h2>" +
			'<p class="sm-update-current">Installed version: <b>' +
			escapeHtml(status.currentVersion) +
			"</b></p>";

		if (status.level === UPDATE_LEVEL_NOTICE) {
			html +=
				'<div class="sm-update-notice">' +
				'<div class="sm-update-notice-title">Version ' +
				escapeHtml(status.latestVersion) +
				" is available</div>" +
				"<p>" +
				(status.summary
					? escapeHtml(status.summary)
					: "This release adds improvements to the toolkit.") +
				" Updating is optional &mdash; your current version keeps working.</p>" +
				"</div>";
		} else if (status.level === UPDATE_LEVEL_IMPORTANT) {
			html +=
				'<div class="sm-update-notice sm-update-notice-important">' +
				'<div class="sm-update-notice-title">Version ' +
				escapeHtml(status.latestVersion) +
				" is available</div>" +
				"<p>" +
				(status.summary
					? escapeHtml(status.summary)
					: "This release contains changes we recommend every account picks up.") +
				"</p>" +
				"</div>";
		} else if (status.checked) {
			html +=
				'<p class="sm-update-ok">You are on the latest version.</p>';
		} else {
			// The check is best-effort. Say so plainly rather than implying the
			// account is up to date when we simply couldn't reach the manifest.
			html +=
				'<p class="sm-update-unknown">We couldn\'t check for updates just now. ' +
				"You can see the current version on GitHub.</p>";
		}

		html +=
			"<h3>How to update</h3>" +
			"<p>Updating means replacing the two script files in your account with the " +
			"latest copies. Your script and deployment records, parameters, and IDs stay " +
			"as they are &mdash; only the file contents change. See the deployment guide " +
			"for the steps.</p>" +
			"<ul>" +
			'<li><a href="' +
			escapeHtml(status.releaseUrl) +
			'" target="_blank" rel="noopener noreferrer">Latest release</a>' +
			" &mdash; download the current scripts and read the release notes</li>" +
			'<li><a href="' +
			toolkitGithubUrl +
			'/blob/main/docs/DEPLOYMENT_GUIDE.md" target="_blank" rel="noopener noreferrer">Deployment guide</a>' +
			" &mdash; how to upload the updated files</li>" +
			"</ul>" +
			"</div>";

		return html;
	}

		// Deletion order: payments/credits first, then invoices/bills, then JEs, then entities
		var GROUP_TYPES = {
		all_transactions: [
			"deposit",
			"customerpayment",
			"creditmemo",
			"invoice",
			"cashrefund",
			"cashsale",
			"vendorpayment",
			"vendorcredit",
			"vendorbill",
			"purchaseorder",
			"check",
			"cashexpense",
			"creditcardrefund",
			"creditcardcharge",
			"transfer",
			"journalentry",
			"journalentry_sm",
		],
		all_entities: ["job", "customer", "vendor", "employee", "item"],
		all_records: [
			"deposit",
			"customerpayment",
			"creditmemo",
			"invoice",
			"cashrefund",
			"cashsale",
			"vendorpayment",
			"vendorcredit",
			"vendorbill",
			"purchaseorder",
			"check",
			"cashexpense",
			"creditcardrefund",
			"creditcardcharge",
			"transfer",
			"journalentry",
			"journalentry_sm",
			"job",
			"customer",
			"vendor",
			"employee",
			"item",
		],
	};

	var RECORD_LABELS = {
		customer: "Customers",
		vendor: "Vendors",
		employee: "Employees",
		item: "Items",
		journalentry: "Journal Entries",
		journalentry_sm: "Journal Entries matching SuiteMigration Trial Balance push",
		deposit: "Deposits",
		invoice: "Invoices",
		cashsale: "Cash Sales",
		customerpayment: "Customer Payments",
		creditmemo: "Credit Memos",
		vendorbill: "Vendor Bills",
		vendorpayment: "Vendor Payments",
		vendorcredit: "Vendor Credits",
		check: "Checks",
		cashexpense: "Cash Expenses",
		creditcardcharge: "Credit Card Charges",
		creditcardrefund: "Credit Card Refunds",
		transfer: "Transfers",
		purchaseorder: "Purchase Orders",
		cashrefund: "Cash Refunds",
		job: "Projects",
	};

	function onRequest(context) {
		var action = context.request.parameters.action;

		if (action === "checkstatus") {
			handleStatusCheck(context);
			return;
		}

		if (context.request.method === "GET") {
			renderForm(context);
		} else if (context.request.method === "POST") {
			handleSubmit(context);
		}
	}

	function renderForm(context) {
		var form = serverWidget.createForm({
			title: "SuiteMigration Admin Toolkit",
		});

		// Resolved once per render and reused by the Delete Records banner and
		// the Updates tab, so a page load makes at most one version check.
		var updateStatus = getUpdateStatus();

		// Confirm the Map/Reduce has every parameter it reads before the user
		// fills in the form, so a missing one is named up front instead of
		// surfacing as a failed (or silently unfiltered) deletion.
		var paramStatus = checkMapReduceParameters();
		var paramsMissing = paramStatus.checked && paramStatus.missing.length > 0;

		var isOneWorld = isOneWorldAccount();

		// Build the date-field placeholder as a format pattern (e.g. DD/MM/YYYY
		// or MM/DD/YYYY) that matches the account's date preference. We format a
		// known date (31 Dec 2025) so the day/month/year are unambiguous, then
		// swap the numbers for DD/MM/YYYY tokens while keeping the account's own
		// separators and field order.
		var datePlaceholder = "";
		try {
			var sampleDate = format.format({
				value: new Date(2025, 11, 31),
				type: format.Type.DATE,
			});
			datePlaceholder = sampleDate
				.replace("2025", "YYYY")
				.replace("31", "DD")
				.replace("12", "MM")
				.replace("25", "YY");
		} catch (e) {
			datePlaceholder = "";
		}

		// --- Tabs ---
		form.addTab({
			id: "custpage_tab_delete",
			label: "Delete Records",
		});
		form.addTab({
			id: "custpage_tab_about",
			label: "About SuiteMigration",
		});
		form.addTab({
			id: "custpage_tab_feature_requests",
			label: "Feature Requests",
		});
		form.addTab({
			id: "custpage_tab_support",
			label: "Support",
		});
		form.addTab({
			id: "custpage_tab_updates",
			label: "Updates",
		});

		// --- Page assets: CSS + client JS.
		// Kept at form level (outside any tab) so the styles and scripts always
		// load, regardless of which tab the user is viewing.
		var filterField = form.addField({
			id: "custpage_page_assets",
			type: serverWidget.FieldType.INLINEHTML,
			label: " ",
		});
		filterField.updateLayoutType({
			layoutType: serverWidget.FieldLayoutType.OUTSIDEABOVE,
		});
		filterField.defaultValue =
			"<style>" +
			".uir-field-group-title { display: none !important; }" +
			".uir-field-group { border: none !important; background: transparent !important; padding: 0 !important; margin: 0 !important; }" +
			".custpage-date-layout { margin-top: 8px; }" +
			".custpage-date-row { display: flex; gap: 20px; flex-wrap: nowrap; }" +
			".custpage-date-row + .custpage-date-row { margin-top: 16px; }" +
			".custpage-date-field { display: flex; flex-direction: column; min-width: 330px; width: 330px; flex: 0 0 330px; }" +
			".custpage-date-field label { margin-bottom: 4px; }" +
			".custpage-date-field .uir-field-wrapper { display: block; width: auto !important; }" +
			".custpage-date-layout .uir-field, .custpage-date-layout .uir-field-wrapper { float: none !important; width: auto !important; }" +
			"#custpage_grp_dates_fields, #custpage_grp_dates_fields_fs { display: none !important; }" +
			"#custpage_trandatefrom, #custpage_trandateto, #custpage_createddatefrom, #custpage_createddateto { width: 240px !important; box-sizing: border-box; }" +
			"[id^='custpage_trandatefrom'], [id^='custpage_trandateto'], [id^='custpage_createddatefrom'], [id^='custpage_createddateto'] { display: none !important; }" +
			"label[for='custpage_trandatefrom']:not(.custpage-date-label), label[for='custpage_trandateto']:not(.custpage-date-label), label[for='custpage_createddatefrom']:not(.custpage-date-label), label[for='custpage_createddateto']:not(.custpage-date-label) { display: none !important; }" +
			".custpage-date-layout [id^='custpage_trandatefrom'], .custpage-date-layout [id^='custpage_trandateto'], .custpage-date-layout [id^='custpage_createddatefrom'], .custpage-date-layout [id^='custpage_createddateto'] { display: inline-block !important; }" +
			".custpage-date-layout .custpage-date-label { display: block !important; }" +
			".custpage-date-label { margin: 0 0 4px 0 !important; padding: 0 !important; width: auto !important; text-align: left; text-transform: uppercase; color: var(--custpage-label-color, inherit); font-size: calc(var(--custpage-label-size, 12px) - 2px); font-weight: normal; letter-spacing: var(--custpage-label-spacing, inherit); }" +
			".custpage-confirm-value { color: #7a3b00; background: #ffe6cc; padding: 0 4px; border-radius: 3px; font-weight: 700; border: 1px solid #ffcc99; }" +
			".sm-modal-overlay { display:none; position:fixed; top:0; left:0; right:0; bottom:0; background:rgba(0,0,0,0.45); z-index:100000; }" +
			".sm-modal-overlay.sm-show { display:flex; align-items:center; justify-content:center; }" +
			".sm-modal { background:#fff; border-radius:8px; max-width:560px; width:90%; box-shadow:0 8px 30px rgba(0,0,0,0.25); overflow:hidden; }" +
			".sm-modal-header { background:#fff8e1; color:#8a6d00; font-weight:700; font-size:16px; padding:16px 20px; border-bottom:1px solid #ffe0a3; }" +
			".sm-modal-body { padding:18px 20px; color:#333; font-size:14px; line-height:1.5; }" +
			".sm-modal-note { padding:0 20px 4px; color:#a01212; font-size:12px; font-weight:600; }" +
			".sm-modal-footer { padding:14px 20px; display:flex; justify-content:flex-end; gap:10px; border-top:1px solid #eee; }" +
			".sm-btn { padding:9px 18px; border-radius:4px; font-size:14px; font-weight:600; cursor:pointer; border:1px solid transparent; }" +
			".sm-btn-cancel { background:#f0f0f0; color:#333; border:1px solid #ccc; }" +
			".sm-btn-cancel:hover { background:#e5e5e5; }" +
			".sm-btn-delete { background:#e53935; color:#fff; }" +
			".sm-btn-delete:hover { background:#d32f2f; }" +
				".sm-help { width:1000px; max-width:100%; padding-top:16px; font-size:13px; line-height:1.55; }" +
				"#custpage_filter_info, #custpage_filter_info_fs, #custpage_filter_info_val { width:auto !important; max-width:none !important; }" +
				aboutContent.styles +
				featureRequestsContent.styles +
				updateStyles +
				"</style>" +
			"<script>" +
			"(function() {" +
			"  var fieldIds = ['custpage_trandatefrom','custpage_trandateto','custpage_createddatefrom','custpage_createddateto'];" +
			"  var labelTextMap = {" +
			"    custpage_trandatefrom: 'TRANSACTION DATE FROM (OPTIONAL)'," +
			"    custpage_trandateto: 'TRANSACTION DATE TO <span style=\"font-size:14px;font-weight:600;color:#c77f02;padding:0 2px\">*</span>'," +
			"    custpage_createddatefrom: 'CREATION DATE FROM (OPTIONAL)'," +
			"    custpage_createddateto: 'CREATION DATE TO <span style=\"font-size:14px;font-weight:600;color:#c77f02;padding:0 2px\">*</span>'" +
			"  };" +
			"  function captureRefStyles() {" +
			"    var refLabel = document.querySelector('label[for=\"custpage_subsidiary\"]') || document.querySelector('label');" +
			"    if (!refLabel) return;" +
			"    var refStyle = window.getComputedStyle(refLabel);" +
			"    var refFontSize = parseFloat(refStyle.fontSize || '0');" +
			"    var smallFontSize = refFontSize ? (refFontSize - 2) + 'px' : '';" +
			"    var root = document.documentElement;" +
			"    if (root) {" +
			"      if (refStyle.color) root.style.setProperty('--custpage-label-color', refStyle.color);" +
			"      if (smallFontSize) root.style.setProperty('--custpage-label-size', smallFontSize);" +
			"      root.style.setProperty('--custpage-label-weight', 'normal');" +
			"      if (refStyle.letterSpacing) root.style.setProperty('--custpage-label-spacing', refStyle.letterSpacing);" +
			"    }" +
			"    var labels = document.querySelectorAll('.custpage-date-label');" +
			"    if (labels && labels.length) {" +
			"      labels.forEach(function(l) {" +
			"        l.style.color = refStyle.color;" +
			"        if (smallFontSize) { l.style.fontSize = smallFontSize; }" +
			"        l.style.fontWeight = 'normal';" +
			"        l.style.letterSpacing = refStyle.letterSpacing;" +
			"        l.style.textTransform = 'uppercase';" +
			"      });" +
			"    }" +
			"  }" +
			"  function moveField(fieldId, rowId) {" +
			"    var row = document.getElementById(rowId);" +
			"    if (!row) return false;" +
			"    var input = document.getElementById(fieldId);" +
			"    if (!input) return false;" +
			"    var wrapper = document.getElementById(fieldId + '_fs') || input.closest('.uir-field-wrapper') || input.closest('.uir-field') || input.parentElement;" +
			"    if (!wrapper) return false;" +
			"    if (wrapper.dataset && wrapper.dataset.moved === '1') return true;" +
			"    var box = document.createElement('div');" +
			"    box.className = 'custpage-date-field';" +
			"    var label = document.querySelector('label[for=\"' + fieldId + '\"]');" +
			"    if (label) {" +
			"      var clone = label.cloneNode(true);" +
			"      clone.className = 'custpage-date-label';" +
			"      clone.style.display = 'block';" +
			"      if (labelTextMap[fieldId]) {" +
			"        clone.innerHTML = labelTextMap[fieldId];" +
			"      } else {" +
			"        clone.textContent = (label.textContent || '').toUpperCase();" +
			"      }" +
			"      box.appendChild(clone);" +
			"    } else if (labelTextMap[fieldId]) {" +
			"      var newLabel = document.createElement('label');" +
			"      newLabel.className = 'custpage-date-label';" +
			"      newLabel.setAttribute('for', fieldId);" +
			"      newLabel.innerHTML = labelTextMap[fieldId];" +
			"      box.appendChild(newLabel);" +
			"    }" +
			"    box.appendChild(wrapper);" +
			"    if (wrapper.dataset) wrapper.dataset.moved = '1';" +
			"    row.appendChild(box);" +
			"    return true;" +
			"  }" +
			"  function applyPlaceholders() {" +
			"    fieldIds.forEach(function(id) {" +
			"      var el = document.getElementById(id);" +
			"      if (el) el.placeholder = " + JSON.stringify(datePlaceholder) + ";" +
			"    });" +
			"  }" +
			"  function tryMoveAll() {" +
			"    var moved = 0;" +
			"    if (moveField('custpage_trandatefrom','custpage_tran_row')) moved++;" +
			"    if (moveField('custpage_trandateto','custpage_tran_row')) moved++;" +
			"    if (moveField('custpage_createddatefrom','custpage_create_row')) moved++;" +
			"    if (moveField('custpage_createddateto','custpage_create_row')) moved++;" +
			"    return moved === 4;" +
			"  }" +
			"  var lastState = '';" +
			"  var hasTrandateOpt = true;" +
			// False on non-OneWorld accounts, where no Subsidiary field is rendered.
			// Without this the Preview button would never enable, because the
			// enable check waits on a field that does not exist.
			"  var SM_HAS_SUB = " +
			(isOneWorld ? "true" : "false") +
			";" +
			// True when the Map/Reduce is missing script parameters. The banner
			// explains why; the button stays disabled until they are added.
			"  var SM_PARAMS_MISSING = " +
			(paramsMissing ? "true" : "false") +
			";" +
			"  var SM_SOURCE_RE = new RegExp(" +
			JSON.stringify(SOURCE_ID_PATTERN.source) +
			");" +
			"  function smSource() {" +
			"    try { return (nlapiGetFieldValue('custpage_source') || '').trim(); } catch(e) { return ''; }" +
			"  }" +
			"  function smSourceError() {" +
			"    var src = smSource(); var ext = '';" +
			"    if (!src) return '';" +
			"    if (!SM_SOURCE_RE.test(src)) return " +
			JSON.stringify(SOURCE_ID_ERROR) +
			";" +
			"    try { ext = nlapiGetFieldValue('custpage_externalid') || ''; } catch(e) {}" +
			"    return ext === 'blank' ? " +
			JSON.stringify(SOURCE_BLANK_ERROR) +
			" : '';" +
			"  }" +
			"  function updateConfirmation() {" +
			"    var div = document.getElementById('custpage_confirmation_text');" +
			"    if (!div) return;" +
			"    var sub = ''; var rec = ''; var mode = 'all'; var pm = '';" +
			"    var subVal = ''; var recVal = ''; var pmVal = '';" +
			"    try { subVal = nlapiGetFieldValue('custpage_subsidiary') || ''; } catch(e) {}" +
			"    try { recVal = nlapiGetFieldValue('custpage_recordtype') || ''; } catch(e) {}" +
			"    try { pmVal = nlapiGetFieldValue('custpage_externalid') || ''; } catch(e) {}" +
			"    if ((SM_HAS_SUB && !subVal) || !recVal || !pmVal) { div.innerHTML = ''; return; }" +
			"    try { sub = nlapiGetFieldText('custpage_subsidiary') || ''; } catch(e) {}" +
			"    try { rec = nlapiGetFieldText('custpage_recordtype') || ''; } catch(e) {}" +
			"    try { pm = nlapiGetFieldText('custpage_externalid') || ''; } catch(e) {}" +
			"    try { mode = nlapiGetFieldValue('custpage_datefilter') || 'all'; } catch(e) {}" +
			"    var isGroup = (recVal === 'all_records' || recVal === 'all_entities' || recVal === 'all_transactions');" +
			"    var groupDesc = '';" +
			"    if (recVal === 'all_records') groupDesc = 'all transactions and all entity/item records';" +
			"    else if (recVal === 'all_entities') groupDesc = 'all Project, Customer, Vendor, Employee, and Item records';" +
			"    else if (recVal === 'all_transactions') groupDesc = 'all transaction records (Deposits, Cash Refunds, Cash Sales, Invoices, Customer Payments, Credit Memos, Vendor Bills, Vendor Payments, Vendor Credits, Purchase Orders, Checks, Cash Expenses, Credit Card Charges, Credit Card Refunds, Transfers, Journal Entries)';" +
			"    var msg = '';" +
			"    var pmDesc = ' (<span class=\"custpage-confirm-value\">' + pm + '</span>)';" +
			// On a non-OneWorld account there is no subsidiary to name, so both
			// phrases collapse to nothing and the sentences still read correctly.
			"    var inSub = SM_HAS_SUB ? (' in <span class=\"custpage-confirm-value\">' + sub + '</span> subsidiary') : '';" +
			"    var thisSub = SM_HAS_SUB ? ' in this subsidiary' : '';" +
			"    if (mode === 'all') {" +
			"      if (isGroup) {" +
			"        msg = '<b>Warning:</b> This will delete <span class=\"custpage-confirm-value\">' + groupDesc + '</span>' + inSub + pmDesc + '. No date filtering will be applied &mdash; every record of these types' + thisSub + ' will be deleted.';" +
			"      } else {" +
			"        msg = '<b>Warning:</b> This will delete <span class=\"custpage-confirm-value\">ALL ' + rec + '</span> records' + inSub + pmDesc + '. No date filtering will be applied &mdash; every record of this type' + thisSub + ' will be deleted.';" +
			"      }" +
			"    } else if (mode === 'trandate') {" +
			"      var f = ''; var t = '';" +
			"      var label = isGroup ? groupDesc : rec;" +
			"      try { f = nlapiGetFieldValue('custpage_trandatefrom') || ''; } catch(e) {}" +
			"      try { t = nlapiGetFieldValue('custpage_trandateto') || ''; } catch(e) {}" +
			"      if (f && t) {" +
			"        msg = 'This will delete <span class=\"custpage-confirm-value\">' + label + '</span>' + inSub + ' with transaction dates from <span class=\"custpage-confirm-value\">' + f + '</span> to <span class=\"custpage-confirm-value\">' + t + '</span>. Records outside this date range will not be deleted.';" +
			"      } else if (t) {" +
			"        msg = 'This will delete <span class=\"custpage-confirm-value\">' + label + '</span>' + inSub + ' with transaction dates before and including <span class=\"custpage-confirm-value\">' + t + '</span>. All records with transaction dates after <span class=\"custpage-confirm-value\">' + t + '</span> will not be deleted.';" +
			"      }" +
			"    } else if (mode === 'createddate') {" +
			"      var f = ''; var t = '';" +
			"      var label = isGroup ? groupDesc : rec;" +
			"      try { f = nlapiGetFieldValue('custpage_createddatefrom') || ''; } catch(e) {}" +
			"      try { t = nlapiGetFieldValue('custpage_createddateto') || ''; } catch(e) {}" +
			"      if (f && t) {" +
			"        msg = 'This will delete <span class=\"custpage-confirm-value\">' + label + '</span>' + inSub + ' with creation dates from <span class=\"custpage-confirm-value\">' + f + '</span> to <span class=\"custpage-confirm-value\">' + t + '</span>. Records outside this date range will not be deleted.';" +
			"      } else if (t) {" +
			"        msg = 'This will delete <span class=\"custpage-confirm-value\">' + label + '</span>' + inSub + ' with creation dates before and including <span class=\"custpage-confirm-value\">' + t + '</span>. All records with creation dates after <span class=\"custpage-confirm-value\">' + t + '</span> will not be deleted.';" +
			"      }" +
			"    }" +
			// The source is only put in the page once it matches the pattern, which
			// allows no HTML characters.
			"    var src = smSource();" +
			"    if (msg && src && !smSourceError()) {" +
			"      msg += '<br><br>Only records from source <span class=\"custpage-confirm-value\">' + src + '</span> will be deleted.';" +
			"    } else if (msg && !src && pmVal !== 'blank') {" +
			"      msg += '<br><br>No Source ID was entered, so matching records from <span class=\"custpage-confirm-value\">every source</span> will be deleted.';" +
			"    }" +
			"    window.__smMsg = msg;" +
			"    div.innerHTML = msg ? '<div style=\"padding:10px;background:#fff3e0;border:1px solid #ff9800;border-radius:4px;margin-top:10px;color:#e65100;font-weight:bold;width:580px;\">' + msg + '</div>' : '';" +
			"  }" +
			"  function toggleDateFields() {" +
			"    var mode = 'all'; var recType = ''; var sub = ''; var pmv = '';" +
			"    var tf = ''; var tt = ''; var cf = ''; var ct = '';" +
			"    try { mode = nlapiGetFieldValue('custpage_datefilter') || 'all'; } catch(e) {}" +
			"    try { recType = nlapiGetFieldValue('custpage_recordtype') || ''; } catch(e) {}" +
			"    try { sub = nlapiGetFieldValue('custpage_subsidiary') || ''; } catch(e) {}" +
			"    try { pmv = nlapiGetFieldValue('custpage_externalid') || ''; } catch(e) {}" +
			"    try { tf = nlapiGetFieldValue('custpage_trandatefrom') || ''; } catch(e) {}" +
			"    try { tt = nlapiGetFieldValue('custpage_trandateto') || ''; } catch(e) {}" +
			"    try { cf = nlapiGetFieldValue('custpage_createddatefrom') || ''; } catch(e) {}" +
			"    try { ct = nlapiGetFieldValue('custpage_createddateto') || ''; } catch(e) {}" +
			"    var state = mode + '|' + recType + '|' + sub + '|' + pmv + '|' + tf + '|' + tt + '|' + cf + '|' + ct + '|' + smSource();" +
			"    if (state === lastState) return;" +
			"    lastState = state;" +
			"    var isEntity = (recType === 'customer' || recType === 'vendor' || recType === 'employee' || recType === 'item' || recType === 'job' || recType === 'all_records' || recType === 'all_entities');" +
			"    if (isEntity && hasTrandateOpt) {" +
			"      try {" +
			"        nlapiRemoveSelectOption('custpage_datefilter', 'trandate');" +
			"        hasTrandateOpt = false;" +
			"        if (mode === 'trandate') {" +
			"          nlapiSetFieldValue('custpage_datefilter', 'createddate');" +
			"          mode = 'createddate';" +
			"        }" +
			"      } catch(e) {}" +
			"    } else if (!isEntity && !hasTrandateOpt && recType) {" +
			"      try {" +
			"        nlapiRemoveSelectOption('custpage_datefilter', null);" +
			"        nlapiInsertSelectOption('custpage_datefilter', 'createddate', 'Created Date');" +
			"        nlapiInsertSelectOption('custpage_datefilter', 'trandate', 'Transaction Date');" +
			"        nlapiInsertSelectOption('custpage_datefilter', 'all', 'All Dates');" +
			"        hasTrandateOpt = true;" +
			"        nlapiSetFieldValue('custpage_datefilter', mode);" +
			"      } catch(e) {}" +
			"    }" +
			"    var layout = document.getElementById('custpage_date_layout');" +
			"    if (!layout) return;" +
			"    var tranRow = document.getElementById('custpage_tran_row');" +
			"    var createRow = document.getElementById('custpage_create_row');" +
			"    if (mode === 'trandate') {" +
			"      layout.style.display = 'block';" +
			"      if (tranRow) tranRow.style.display = 'flex';" +
			"      if (createRow) createRow.style.display = 'none';" +
			"    } else if (mode === 'createddate') {" +
			"      layout.style.display = 'block';" +
			"      if (tranRow) tranRow.style.display = 'none';" +
			"      if (createRow) createRow.style.display = 'flex';" +
			"    } else {" +
			"      layout.style.display = 'none';" +
			"    }" +
			"    updateConfirmation();" +
			"  }" +
			"  function updateSubmitButton() {" +
			"    var sub='', rec='', pm='', mode='all', tt='', ct='';" +
			"    try { sub = nlapiGetFieldValue('custpage_subsidiary') || ''; } catch(e) {}" +
			"    try { rec = nlapiGetFieldValue('custpage_recordtype') || ''; } catch(e) {}" +
			"    try { pm = nlapiGetFieldValue('custpage_externalid') || ''; } catch(e) {}" +
			"    try { mode = nlapiGetFieldValue('custpage_datefilter') || 'all'; } catch(e) {}" +
			"    try { tt = nlapiGetFieldValue('custpage_trandateto') || ''; } catch(e) {}" +
			"    try { ct = nlapiGetFieldValue('custpage_createddateto') || ''; } catch(e) {}" +
			"    var ok = !SM_PARAMS_MISSING && (!SM_HAS_SUB || !!sub) && !!rec && !!pm;" +
			"    if (ok && mode === 'trandate') ok = !!tt;" +
			"    if (ok && mode === 'createddate') ok = !!ct;" +
			"    var btns = [];" +
			"    var ids = ['submitter','secondarysubmitter'];" +
			"    for (var k = 0; k < ids.length; k++) { var e = document.getElementById(ids[k]); if (e) btns.push(e); }" +
			"    var nodes = document.querySelectorAll('input[type=\"submit\"], button, input.rndbuttoninpt, a.rndbuttoninpt');" +
			"    for (var n = 0; n < nodes.length; n++) {" +
			"      var node = nodes[n];" +
			"      var lbl = (node.value || node.textContent || '').replace(/\\s+/g, ' ').trim();" +
			"      if (lbl === 'Preview Deletion' && btns.indexOf(node) === -1) btns.push(node);" +
			"    }" +
			"    var tip = ok ? '' : SM_PARAMS_MISSING ? 'Deletion is disabled until the missing Map/Reduce script parameters are added. See the message at the top of the page.' : 'Select a subsidiary, External ID option, and record type (and a To date when a date range is chosen) to continue.';" +
			"    function styleEl(el, off) {" +
			"      if (!el) return;" +
			"      var props = { 'background-color':'#8b929b','background-image':'none','color':'#f4f5f6','border-color':'#8b929b','border-top-color':'#8b929b','border-bottom-color':'#8b929b','border-left-color':'#8b929b','border-right-color':'#8b929b','box-shadow':'none','text-shadow':'none','outline':'none','opacity':'1' };" +
			"      for (var p in props) {" +
			"        if (off) { el.style.setProperty(p, props[p], 'important'); } else { el.style.removeProperty(p); }" +
			"      }" +
			"      el.style.filter = '';" +
			"      el.style.cursor = off ? 'not-allowed' : '';" +
			"      el.style.pointerEvents = off ? 'none' : '';" +
			"    }" +
			"    for (var i = 0; i < btns.length; i++) {" +
			"      var b = btns[i];" +
			"      try { b.disabled = !ok; } catch(e) {}" +
			"      b.title = tip;" +
			"      styleEl(b, !ok);" +
			"      styleEl(b.parentElement, !ok);" +
			"    }" +
			"    smSetup();" +
			"  }" +
			"  function smGetMsg() {" +
			"    if (window.__smMsg && window.__smMsg.replace(/\\s/g,'') !== '') return window.__smMsg;" +
			"    return 'You are about to permanently delete the selected records. Do you want to proceed?';" +
			"  }" +
			"  function smShowModal() {" +
			"    var body = document.getElementById('smModalBody');" +
			"    var overlay = document.getElementById('smModalOverlay');" +
			"    if (!body || !overlay) return;" +
			"    body.innerHTML = smGetMsg();" +
			"    overlay.className = 'sm-modal-overlay sm-show';" +
			"  }" +
			"  function smHideModal() {" +
			"    var overlay = document.getElementById('smModalOverlay');" +
			"    if (overlay) overlay.className = 'sm-modal-overlay';" +
			"  }" +
			// Hide the form buttons while the About tab is showing — they belong to
			// the deletion form only. Visibility of a known Delete-tab field tells us
			// which tab is active, without relying on NetSuite's tab markup.
			"  function smToggleButtons() {" +
			// Probe a visible element inside the Delete tab. Never probe
			// custpage_* select ids — those are hidden value inputs and always
			// report offsetParent === null. If the probe is missing, do nothing
			// so the buttons stay visible.
			"    var probe = document.querySelector('.sm-help');" +
			"    if (!probe) return;" +
			"    var onDeleteTab = probe.offsetParent !== null;" +
			"    var ids = ['submitter', 'secondarysubmitter'];" +
			"    for (var i = 0; i < ids.length; i++) {" +
			"      var el = document.getElementById(ids[i]);" +
			"      if (el) { el.style.display = onDeleteTab ? '' : 'none'; }" +
			"    }" +
			"  }" +
			// NetSuite renders SELECT fields as a typeable input; make them read-only
			// so the shown option text cannot be blanked with Backspace. The dropdown
			// arrow and option picking still work normally.
			"  function smLockSelects() {" +
			"    var base = ['custpage_subsidiary','custpage_externalid','custpage_recordtype','custpage_datefilter'];" +
			"    for (var i = 0; i < base.length; i++) {" +
			"      var cands = [document.getElementById('inpt_' + base[i] + '1'), document.getElementById('inpt_' + base[i]), document.getElementById(base[i])];" +
			"      for (var c = 0; c < cands.length; c++) {" +
			"        try {" +
			"          var el = cands[c];" +
			"          if (el && el.tagName === 'INPUT' && el.type !== 'hidden' && !el.readOnly) {" +
			"            el.readOnly = true;" +
			"            el.setAttribute('autocomplete', 'off');" +
			"            el.addEventListener('keydown', function(ev) {" +
			"              var k = ev.key;" +
			"              if (k === 'Backspace' || k === 'Delete') { ev.preventDefault(); }" +
			"            });" +
			"          }" +
			"        } catch(e) {}" +
			"      }" +
			"    }" +
			"  }" +
			"  function smSetup() {" +
			"    smToggleButtons();" +
			"    smLockSelects();" +
			"    var ov = document.getElementById('smModalOverlay');" +
			"    if (ov && ov.parentNode !== document.body) { document.body.appendChild(ov); }" +
			"    var c = document.getElementById('smCancelBtn');" +
			"    var d = document.getElementById('smConfirmBtn');" +
			"    if (c && !c.getAttribute('data-wired')) { c.setAttribute('data-wired','1'); c.addEventListener('click', function(){ smHideModal(); }); }" +
			"    if (d && !d.getAttribute('data-wired')) { d.setAttribute('data-wired','1'); d.addEventListener('click', function(){ window.__smConfirmed = true; smHideModal(); if (window.__smPendingBtn) { window.__smPendingBtn.click(); } }); }" +
			"  }" +
			"  function init() {" +
			"    captureRefStyles();" +
			"    applyPlaceholders();" +
			"    updateSubmitButton();" +
			"    setInterval(toggleDateFields, 300);" +
			"    setInterval(updateSubmitButton, 300);" +
			"    document.addEventListener('click', function(e) {" +
			"      var t = e.target;" +
			"      var btn = (t && t.closest) ? t.closest('input[type=\"submit\"], button, .rndbuttoninpt, a.rndbuttoninpt') : null;" +
			"      if (!btn) return;" +
			"      var lbl = (btn.value || btn.textContent || '').replace(/\\s+/g,' ').trim();" +
			"      var isDel = (btn.id === 'submitter' || btn.id === 'secondarysubmitter' || lbl === 'Preview Deletion');" +
			"      if (!isDel) return;" +
			"      if (window.__smConfirmed) return;" +
			"      e.preventDefault(); e.stopImmediatePropagation();" +
			"      var srcErr = smSourceError();" +
			"      if (srcErr) { alert(srcErr); return; }" +
			"      window.__smPendingBtn = btn;" +
			// Refresh now: a source typed just before the click may not have been
			// picked up by the timer yet.
			"      toggleDateFields();" +
			"      smShowModal();" +
			"    }, true);" +
			"    var attempts = 0;" +
			"    var timer = setInterval(function() {" +
			"      attempts++;" +
			"      if (tryMoveAll() || attempts >= 40) {" +
			"        lastState = '__force__';" +
			"        toggleDateFields();" +
			"        captureRefStyles();" +
			"        setTimeout(captureRefStyles, 50);" +
			"        clearInterval(timer);" +
			"      }" +
			"    }, 50);" +
			"  }" +
			"  if (document.readyState === 'loading') {" +
			"    document.addEventListener('DOMContentLoaded', init);" +
			"  } else {" +
			"    init();" +
			"  }" +
			"})();" +
			"</script>";

		// --- Alerts (Delete Records tab) ---
		// One slot for every banner, placed above the instructions so it is the
		// first thing on the tab the page opens on. Setup errors come first:
		// they stop deletion, an update alert does not. The update alert is only
		// rendered for the important level.
		var alertsHtml = buildParameterAlertHtml(paramStatus);
		if (updateStatus.level === UPDATE_LEVEL_IMPORTANT) {
			alertsHtml += buildImportantAlertHtml(updateStatus);
		}
		if (alertsHtml) {
			form.addFieldGroup({
				id: "custpage_grp_alerts",
				label: " ",
				tab: "custpage_tab_delete",
			});
			var alertsField = form.addField({
				id: "custpage_alerts",
				type: serverWidget.FieldType.INLINEHTML,
				label: " ",
				container: "custpage_grp_alerts",
			});
			alertsField.defaultValue = alertsHtml;
		}

		// --- Instructions (Delete Records tab) ---
		form.addFieldGroup({
			id: "custpage_grp_info",
			label: " ",
			tab: "custpage_tab_delete",
		});
		var infoField = form.addField({
			id: "custpage_filter_info",
			type: serverWidget.FieldType.INLINEHTML,
			label: " ",
			container: "custpage_grp_info",
		});
		infoField.defaultValue =
			'<div class="sm-help">' +
			"<b>Getting started:</b> Select " +
			(isOneWorld ? "a Subsidiary, an" : "an") +
			" External ID option, and Record Type, then choose a Date Filter. A confirmation summary appears for you to review before anything is deleted.<br>" +
			"<ul style='margin:8px 0;padding-left:20px;line-height:1.5;'>" +
			"<li><b>External ID</b> &mdash; which records to target, based on their External ID:" +
			"<ul style='margin:4px 0;'>" +
			"<li>All records (Blank + All populated values) &mdash; every record, whether it has an External ID or not.</li>" +
			"<li>All populated values &mdash; records that have an External ID (any value).</li>" +
			"<li>Blank &mdash; records with no External ID.</li>" +
			"<li>All populated values that match SuiteMigration &mdash; records whose External ID matches the SuiteMigration format.</li>" +
			"</ul></li>" +
			"<li><b>Source ID</b> &mdash; optional. Deletes only the records that came from one SuiteMigration source, for when several sources share " +
			(isOneWorld ? "a subsidiary" : "this account") +
			". Enter the part of the External ID before the first double underscore: for <code>1111__55__txn_901</code>, enter <code>1111</code>. " +
			"Leave it blank to include every source. Trial Balance push journal entries are not deleted when a Source ID is entered.</li>" +
			"<li><b>Record Type</b> &mdash; a single record type, or a group option: All Records, All Entities (Customers, Vendors, Employees, Items, Projects), or All Transactions.</li>" +
			"<li><b>Date Filter</b> &mdash; how records are matched by date:" +
			"<ul style='margin:4px 0;'>" +
			"<li>Created Date &mdash; filters by the date each record was created (all record types).</li>" +
			"<li>Transaction Date &mdash; filters by transaction date (transactions only).</li>" +
			"<li>All Dates &mdash; no date filtering; deletes every matching record.</li>" +
			"</ul></li>" +
			"<li>The From date is optional &mdash; leave it blank to delete everything up to and including the To date.</li>" +
			"<li>All dates are inclusive &mdash; both the From and To dates fall within the deletion range.</li>" +
			"</ul></div>";

		// --- Row 1: Subsidiary ---
		// Non-OneWorld accounts have no subsidiaries at all, so the field is not
		// created and nothing downstream asks for one.
		if (isOneWorld) {
			form.addFieldGroup({
				id: "custpage_grp_subsidiary",
				label: " ",
				tab: "custpage_tab_delete",
			});
			var subsidiaryField = form.addField({
				id: "custpage_subsidiary",
				type: serverWidget.FieldType.SELECT,
				label: "Subsidiary",
				container: "custpage_grp_subsidiary",
			});
			subsidiaryField.isMandatory = true;
			subsidiaryField.addSelectOption({
				value: "",
				text: "-- Select Subsidiary --",
			});
			loadSubsidiaries().forEach(function (sub) {
				subsidiaryField.addSelectOption({
					value: sub.id,
					text: sub.name,
				});
			});
		}

		// --- External ID (below Subsidiary) ---
		form.addFieldGroup({
			id: "custpage_grp_externalid",
			label: " ",
			tab: "custpage_tab_delete",
		});
		var externalIdField = form.addField({
			id: "custpage_externalid",
			type: serverWidget.FieldType.SELECT,
			label: "External ID",
			container: "custpage_grp_externalid",
		});
		externalIdField.isMandatory = true;
		externalIdField.addSelectOption({
			value: "",
			text: "-- Select External ID Criteria --",
		});
		externalIdField.addSelectOption({
			value: "all",
			text: "All records (Blank + All populated values)",
		});
		externalIdField.addSelectOption({
			value: "populated",
			text: "All populated values",
		});
		externalIdField.addSelectOption({
			value: "blank",
			text: "Blank",
		});
		externalIdField.addSelectOption({
			value: "sm_match",
			text: "All populated values that match SuiteMigration",
		});

		// --- Source ID (below External ID, optional) ---
		form.addFieldGroup({
			id: "custpage_grp_source",
			label: " ",
			tab: "custpage_tab_delete",
		});
		form.addField({
			id: "custpage_source",
			type: serverWidget.FieldType.TEXT,
			label: "Source ID (optional)",
			container: "custpage_grp_source",
		});

		// --- Row 2: Record Type ---
		form.addFieldGroup({
			id: "custpage_grp_recordtype",
			label: " ",
			tab: "custpage_tab_delete",
		});
		var recordTypeField = form.addField({
			id: "custpage_recordtype",
			type: serverWidget.FieldType.SELECT,
			label: "Record Type",
			container: "custpage_grp_recordtype",
		});
		recordTypeField.isMandatory = true;
		recordTypeField.addSelectOption({
			value: "",
			text: "-- Select Record Type --",
		});
		// --- Group Options ---
		recordTypeField.addSelectOption({
			value: "all_records",
			text: "All Records",
		});
		recordTypeField.addSelectOption({
			value: "all_entities",
			text: "All Entities (Customers, Vendors, Employees, Items, Projects)",
		});
		recordTypeField.addSelectOption({
			value: "all_transactions",
			text: "All Transactions (including Journal Entries)",
		});
		// --- Individual Options ---
		recordTypeField.addSelectOption({
			value: "customer",
			text: "Customers",
		});
		recordTypeField.addSelectOption({ value: "vendor", text: "Vendors" });
		recordTypeField.addSelectOption({
			value: "employee",
			text: "Employees",
		});
		recordTypeField.addSelectOption({ value: "item", text: "Items" });
		recordTypeField.addSelectOption({ value: "job", text: "Projects" });
		recordTypeField.addSelectOption({
			value: "journalentry",
			text: "Journal Entries",
		});
		recordTypeField.addSelectOption({
			value: "journalentry_sm",
			text: "Journal Entries matching SuiteMigration Trial Balance push",
		});
		recordTypeField.addSelectOption({
			value: "invoice",
			text: "Invoices",
		});
		recordTypeField.addSelectOption({
			value: "customerpayment",
			text: "Customer Payments",
		});
		recordTypeField.addSelectOption({
			value: "creditmemo",
			text: "Credit Memos",
		});
		recordTypeField.addSelectOption({
			value: "vendorbill",
			text: "Vendor Bills",
		});
		recordTypeField.addSelectOption({
			value: "vendorpayment",
			text: "Vendor Payments",
		});
		recordTypeField.addSelectOption({
			value: "vendorcredit",
			text: "Vendor Credits",
		});
		recordTypeField.addSelectOption({
			value: "check",
			text: "Checks",
		});
		recordTypeField.addSelectOption({
			value: "deposit",
			text: "Deposits",
		});
		recordTypeField.addSelectOption({
			value: "cashsale",
			text: "Cash Sales",
		});
		recordTypeField.addSelectOption({
			value: "creditcardcharge",
			text: "Credit Card Charges",
		});
		recordTypeField.addSelectOption({
			value: "creditcardrefund",
			text: "Credit Card Refunds",
		});
		recordTypeField.addSelectOption({
			value: "purchaseorder",
			text: "Purchase Orders",
		});
		recordTypeField.addSelectOption({
			value: "cashrefund",
			text: "Cash Refunds",
		});
		recordTypeField.addSelectOption({
			value: "cashexpense",
			text: "Cash Expenses",
		});
		recordTypeField.addSelectOption({
			value: "transfer",
			text: "Transfers",
		});

		// --- Row 3: Date Filter ---
		form.addFieldGroup({
			id: "custpage_grp_datefilter",
			label: " ",
			tab: "custpage_tab_delete",
		});
		var dateFilterField = form.addField({
			id: "custpage_datefilter",
			type: serverWidget.FieldType.SELECT,
			label: "Date Filter",
			container: "custpage_grp_datefilter",
		});
		dateFilterField.isMandatory = true;
		dateFilterField.addSelectOption({
			value: "createddate",
			text: "Created Date",
		});
		dateFilterField.addSelectOption({
			value: "trandate",
			text: "Transaction Date",
		});
		dateFilterField.addSelectOption({
			value: "all",
			text: "All Dates",
		});
		dateFilterField.defaultValue = "createddate";

		// --- Date Layout (custom rows for tighter spacing) ---
		form.addFieldGroup({
			id: "custpage_grp_dates_layout",
			label: " ",
			tab: "custpage_tab_delete",
		});
		var dateLayoutField = form.addField({
			id: "custpage_date_layout",
			type: serverWidget.FieldType.INLINEHTML,
			label: " ",
			container: "custpage_grp_dates_layout",
		});
		dateLayoutField.defaultValue =
			'<div id="custpage_date_layout" class="custpage-date-layout" style="display:none;">' +
			'<div class="custpage-date-row" id="custpage_tran_row"></div>' +
			'<div class="custpage-date-row" id="custpage_create_row"></div>' +
			"</div>";

		// --- Date Fields (hidden group; moved into layout on load) ---
		form.addFieldGroup({
			id: "custpage_grp_dates_fields",
			label: " ",
			tab: "custpage_tab_delete",
		});
		var tranDateFromField = form.addField({
			id: "custpage_trandatefrom",
			type: serverWidget.FieldType.DATE,
			label: "Transaction Date From",
			container: "custpage_grp_dates_fields",
		});
		var tranDateToField = form.addField({
			id: "custpage_trandateto",
			type: serverWidget.FieldType.DATE,
			label: "Transaction Date To",
			container: "custpage_grp_dates_fields",
		});
		tranDateToField.updateBreakType({
			breakType: serverWidget.FieldBreakType.STARTCOL,
		});

		var createdDateFromField = form.addField({
			id: "custpage_createddatefrom",
			type: serverWidget.FieldType.DATE,
			label: "Creation Date From",
			container: "custpage_grp_dates_fields",
		});
		var createdDateToField = form.addField({
			id: "custpage_createddateto",
			type: serverWidget.FieldType.DATE,
			label: "Creation Date To",
			container: "custpage_grp_dates_fields",
		});
		createdDateToField.updateBreakType({
			breakType: serverWidget.FieldBreakType.STARTCOL,
		});

		// --- Confirmation Text ---
		form.addFieldGroup({
			id: "custpage_grp_confirm",
			label: " ",
			tab: "custpage_tab_delete",
		});
		var confirmField = form.addField({
			id: "custpage_confirmation",
			type: serverWidget.FieldType.INLINEHTML,
			label: " ",
			container: "custpage_grp_confirm",
		});
		confirmField.defaultValue =
			'<div id="custpage_confirmation_text" style="display:none;"></div>' +
			'<div id="smModalOverlay" class="sm-modal-overlay">' +
			'<div class="sm-modal">' +
			'<div class="sm-modal-header">&#9888; Confirm Deletion</div>' +
			'<div class="sm-modal-body" id="smModalBody"></div>' +
			'<div class="sm-modal-note">This action is permanent and cannot be undone.</div>' +
			'<div class="sm-modal-footer">' +
			'<button type="button" id="smCancelBtn" class="sm-btn sm-btn-cancel">Cancel</button>' +
			'<button type="button" id="smConfirmBtn" class="sm-btn sm-btn-delete">Delete Records</button>' +
			"</div></div></div>";

		// --- About tab (SuiteMigration + this toolkit) ---
		form.addFieldGroup({
			id: "custpage_grp_about",
			label: " ",
			tab: "custpage_tab_about",
		});
		var aboutField = form.addField({
			id: "custpage_about",
			type: serverWidget.FieldType.INLINEHTML,
			label: " ",
			container: "custpage_grp_about",
		});
		aboutField.defaultValue = aboutContent.html;

		// --- Feature Requests tab ---
		form.addFieldGroup({
			id: "custpage_grp_feature_requests",
			label: " ",
			tab: "custpage_tab_feature_requests",
		});
		var featureRequestsField = form.addField({
			id: "custpage_feature_requests",
			type: serverWidget.FieldType.INLINEHTML,
			label: " ",
			container: "custpage_grp_feature_requests",
		});
		featureRequestsField.defaultValue = featureRequestsContent.html;

		// --- Support tab ---
		form.addFieldGroup({
			id: "custpage_grp_support",
			label: " ",
			tab: "custpage_tab_support",
		});
		var supportField = form.addField({
			id: "custpage_support",
			type: serverWidget.FieldType.INLINEHTML,
			label: " ",
			container: "custpage_grp_support",
		});
		supportField.defaultValue = supportContent.html;

		// --- Updates tab ---
		form.addFieldGroup({
			id: "custpage_grp_updates",
			label: " ",
			tab: "custpage_tab_updates",
		});
		var updatesField = form.addField({
			id: "custpage_updates",
			type: serverWidget.FieldType.INLINEHTML,
			label: " ",
			container: "custpage_grp_updates",
		});
		updatesField.defaultValue = buildUpdatesTabHtml(updateStatus);

		form.addSubmitButton({ label: "Preview Deletion" });
		context.response.writePage(form);
	}

	function handleSubmit(context) {
		var recordType = context.request.parameters.custpage_recordtype;
		var subsidiaryId = context.request.parameters.custpage_subsidiary;
		var externalIdMode = context.request.parameters.custpage_externalid;
		var sourceParam = (
			context.request.parameters.custpage_source || ""
		).trim();
		var dateFilter = context.request.parameters.custpage_datefilter;
		var tranDateFrom = context.request.parameters.custpage_trandatefrom;
		var tranDateTo = context.request.parameters.custpage_trandateto;
		var createdDateFrom =
			context.request.parameters.custpage_createddatefrom;
		var createdDateTo = context.request.parameters.custpage_createddateto;

		// Chain parameters (for grouped type sequential processing)
		var chainRemaining =
			context.request.parameters.custpage_chain_remaining || "";
		var chainTotal = parseInt(
			context.request.parameters.custpage_chain_total || "0",
			10,
		);
		var chainIndex = parseInt(
			context.request.parameters.custpage_chain_index || "0",
			10,
		);
		var chainCompleted =
			context.request.parameters.custpage_chain_completed || "";
		var isChainRequest = chainTotal > 0;

		// Running deleted/failed totals carried across chain steps (grouped deletes)
		var accDeleted = parseInt(
			context.request.parameters.custpage_acc_deleted || "0",
			10,
		);
		var accFailed = parseInt(
			context.request.parameters.custpage_acc_failed || "0",
			10,
		);
		var accSkipped = parseInt(
			context.request.parameters.custpage_acc_skipped || "0",
			10,
		);
		var accResults = context.request.parameters.custpage_acc_results || "";

		// Subsidiary is only required — and only present — on OneWorld accounts.
		var isOneWorld = isOneWorldAccount();

		// Validate required fields (skip for chain requests — already validated)
		if (
			!isChainRequest &&
			(!recordType ||
				(isOneWorld && !subsidiaryId) ||
				!externalIdMode ||
				!dateFilter)
		) {
			context.response.write(
				'<h3 style="color: red;">Please select ' +
					(isOneWorld ? "a subsidiary, an" : "an") +
					" External ID option, record type, and date filter option.</h3>" +
					'<p><a href="javascript:history.back()">Go Back</a></p>',
			);
			return;
		}

		// Validate the source. Chain steps always carry one (a source ID or
		// ALL_SOURCES), so a step that lost it stops here rather than deleting
		// every source's records.
		var sourceId = sourceParam === ALL_SOURCES ? "" : sourceParam;
		var sourceError = "";
		if (isChainRequest && !sourceParam) {
			sourceError =
				"Deletion stopped: the source was lost between record types. Start the deletion again.";
		} else if (sourceId && !SOURCE_ID_PATTERN.test(sourceId)) {
			sourceError = SOURCE_ID_ERROR;
		} else if (sourceId && externalIdMode === "blank") {
			sourceError = SOURCE_BLANK_ERROR;
		}
		if (sourceError) {
			context.response.write(
				'<h3 style="color: red;">' +
					sourceError +
					"</h3>" +
					'<p><a href="javascript:history.back()">Go Back</a></p>',
			);
			return;
		}

		// Validate Transaction Date To when Transaction Date is selected
		if (dateFilter === "trandate" && !tranDateTo) {
			context.response.write(
				'<h3 style="color: red;">Please provide a Transaction Date To.</h3>' +
					'<p><a href="javascript:history.back()">Go Back</a></p>',
			);
			return;
		}

		// Validate Creation Date To when Created Date is selected
		if (dateFilter === "createddate" && !createdDateTo) {
			context.response.write(
				'<h3 style="color: red;">Please provide a Creation Date To.</h3>' +
					'<p><a href="javascript:history.back()">Go Back</a></p>',
			);
			return;
		}

		// Refuse to start a deletion the Map/Reduce can't run correctly. This
		// matters most for the date parameters: if a "To" parameter is missing,
		// the Map/Reduce reads null and would apply no date filter at all.
		// Checked once on the first request; chain steps reuse that answer.
		// A check that couldn't complete never blocks (see the helper).
		if (!isChainRequest) {
			var paramStatus = checkMapReduceParameters();
			if (paramStatus.checked && paramStatus.missing.length) {
				context.response.write(
					'<h3 style="color: red;">Deletion not started: the Map/Reduce script is missing ' +
						(paramStatus.missing.length === 1
							? "a required parameter"
							: paramStatus.missing.length +
								" required parameters") +
						".</h3>" +
						"<ul>" +
						describeMissingParameters(paramStatus.missing)
							.map(function (line) {
								return "<li>" + line + "</li>";
							})
							.join("") +
						"</ul>" +
						"<p>Add " +
						(paramStatus.missing.length === 1 ? "it" : "them") +
						" on the <b>Parameters</b> subtab of the Map/Reduce script record (<code>" +
						escapeHtml(MR_SCRIPT_ID) +
						'</code>), then reload the toolkit. <a href="' +
						escapeHtml(PARAMETERS_GUIDE_URL) +
						'" target="_blank" rel="noopener noreferrer">Deployment guide</a></p>' +
						'<p><a href="javascript:history.back()">Go Back</a></p>',
				);
				return;
			}
		}

		// Resolve group types into ordered list for first submission
		var isGroupType = GROUP_TYPES.hasOwnProperty(recordType);
		var typeList = [];
		var currentType = recordType;

		if (isGroupType && !isChainRequest) {
			typeList = GROUP_TYPES[recordType].slice();
			currentType = typeList.shift();
			chainTotal = typeList.length + 1;
			chainIndex = 1;
			chainRemaining = typeList.join(",");
			chainCompleted = "";
		}

		// For transactions using createddate mode, override to createddate for entity types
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
		var isCurrentTransaction =
			TRANSACTION_TYPES.indexOf(currentType) !== -1;
		var effectiveDateFilter = dateFilter;
		if (
			dateFilter === "trandate" &&
			!isCurrentTransaction &&
			isChainRequest
		) {
			// Entity type in a chain — skip trandate, use createddate instead
			effectiveDateFilter = "createddate";
		}

		try {
			var scriptTask = task.create({
				taskType: task.TaskType.MAP_REDUCE,
			});
			scriptTask.scriptId = MR_SCRIPT_ID;
			scriptTask.deploymentId = MR_DEPLOYMENT_ID;

			var params = {
				custscript_sm_recordtype: currentType,
				custscript_sm_subsidiary: subsidiaryId || "",
				custscript_sm_externalid: externalIdMode,
				custscript_sm_source: sourceId || ALL_SOURCES,
			};

			// Pass date params based on effective mode
			if (effectiveDateFilter === "trandate") {
				if (tranDateFrom) {
					params.custscript_sm_trandate_from = tranDateFrom;
				}
				params.custscript_sm_trandate_to = tranDateTo;
			} else if (effectiveDateFilter === "createddate") {
				if (createdDateFrom) {
					params.custscript_sm_createddate_from = createdDateFrom;
				}
				params.custscript_sm_createddate_to = createdDateTo;
			}

			scriptTask.params = params;

			var taskId = scriptTask.submit();
			log.audit(
				"Task Submitted",
				"Task ID: " +
					taskId +
					", Mode: " +
					dateFilter +
					", Source: " +
					(sourceId || "All") +
					", Record Type: " +
					currentType +
					(chainTotal
						? " (" + chainIndex + "/" + chainTotal + ")"
						: ""),
			);

			// Build chain info for progress page
			var chainInfo = null;
			if (isGroupType || isChainRequest) {
				chainInfo = {
					remaining: chainRemaining,
					total: chainTotal,
					index: chainIndex,
					completed: chainCompleted,
					dateFilter: dateFilter,
					externalIdMode: externalIdMode,
					source: sourceId || ALL_SOURCES,
					subsidiaryId: subsidiaryId,
					tranDateFrom: tranDateFrom || "",
					tranDateTo: tranDateTo || "",
					createdDateFrom: createdDateFrom || "",
					createdDateTo: createdDateTo || "",
				};
			}

			renderProgressPage(
				context,
				taskId,
				currentType,
				chainInfo,
				accDeleted,
				accFailed,
				accResults,
				accSkipped,
				sourceId,
			);
		} catch (error) {
			log.error("Error Submitting Task", error);

			var errorMessage = error.message;
			if (errorMessage.indexOf("already") !== -1) {
				errorMessage =
					"A delete task is already running. Please wait for it to complete.";
			}

			context.response.write(
				'<h3 style="color: red;">Error: ' +
					errorMessage +
					"</h3>" +
					'<p><a href="javascript:history.back()">Go Back</a></p>',
			);
		}
	}

	function handleStatusCheck(context) {
		var taskId = context.request.parameters.taskId;

		if (!taskId) {
			context.response.write(JSON.stringify({ error: "No task ID" }));
			return;
		}

		try {
			var taskStatus = task.checkStatus({ taskId: taskId });

			var percentComplete = 0;
			if (taskStatus.getPercentageCompleted) {
				percentComplete = taskStatus.getPercentageCompleted();
			}

			// Reduce counts drive an accurate, deletion-based progress bar.
			// Deletion happens in the reduce phase and map emits one key per
			// record, so totalReduce ~= records to delete and pendingReduce =
			// records not yet processed. All guarded in case a getter is absent.
			var stage = "";
			var totalReduce = 0;
			var pendingReduce = 0;
			try {
				stage = taskStatus.getCurrentStage() || "";
			} catch (e) {}
			try {
				totalReduce = taskStatus.getTotalReduceCount() || 0;
			} catch (e) {}
			try {
				pendingReduce = taskStatus.getPendingReduceCount() || 0;
			} catch (e) {}

			// On completion, read the deleted/failed counts the Map/Reduce
			// wrote to the shared cache. Best-effort — null if unavailable.
			var deleted = null;
			var failed = null;
			var skipped = null;
			if (taskStatus.status === "COMPLETE") {
				try {
					var resultCache = cache.getCache({
						name: RESULT_CACHE_NAME,
						scope: cache.Scope.PUBLIC,
					});
					var cachedResult = resultCache.get({
						key: RESULT_CACHE_KEY,
					});
					if (cachedResult) {
						var parsed = JSON.parse(cachedResult);
						deleted = parsed.deleted;
						failed = parsed.failed;
						skipped = parsed.skipped;
					}
				} catch (e) {}
			}

			context.response.write(
				JSON.stringify({
					status: taskStatus.status,
					percentComplete: percentComplete,
					stage: stage,
					totalReduce: totalReduce,
					pendingReduce: pendingReduce,
					deleted: deleted,
					failed: failed,
					skipped: skipped,
				}),
			);
		} catch (e) {
			context.response.write(
				JSON.stringify({ error: e.message, status: "UNKNOWN" }),
			);
		}
	}

	function renderProgressPage(
		context,
		taskId,
		recordType,
		chainInfo,
		accDeleted,
		accFailed,
		accResults,
		accSkipped,
		sourceId,
	) {
		accSkipped = accSkipped || 0;
		accDeleted = accDeleted || 0;
		accFailed = accFailed || 0;
		accResults = accResults || "";

		// Parse per-type results carried across chain steps.
		// Format: "type:deleted:failed:skipped|type:deleted:failed:skipped"
		var resultsMap = {};
		if (accResults) {
			var resultEntries = accResults.split("|");
			for (var ri = 0; ri < resultEntries.length; ri++) {
				var rp = resultEntries[ri].split(":");
				if (rp.length === 4) {
					resultsMap[rp[0]] = { d: rp[1], f: rp[2], s: rp[3] };
				}
			}
		}

		var suiteletUrl = url.resolveScript({
			scriptId: runtime.getCurrentScript().id,
			deploymentId: runtime.getCurrentScript().deploymentId,
		});

		var isChain = chainInfo !== null && chainInfo !== undefined;
		var chainTotal = isChain ? chainInfo.total : 0;
		var chainIndex = isChain ? chainInfo.index : 0;
		var chainRemaining = isChain ? chainInfo.remaining : "";
		var chainCompleted = isChain ? chainInfo.completed : "";
		var recordLabel = RECORD_LABELS[recordType] || recordType;

		// Build the type status list for chain progress
		var typeListHtml = "";
		if (isChain) {
			var completedArr = chainCompleted
				? chainCompleted.split(",")
				: [];
			var remainingArr = chainRemaining
				? chainRemaining.split(",")
				: [];

			typeListHtml += '<div class="chain-progress">';
			typeListHtml +=
				'<h3 id="chainProgressTitle">Overall Progress (' +
				chainIndex +
				" of " +
				chainTotal +
				")</h3>";
			typeListHtml += '<div class="type-list">';

			// Completed types (with per-type deleted/failed counts when known)
			for (var c = 0; c < completedArr.length; c++) {
				if (completedArr[c]) {
					var ctype = completedArr[c];
					var cLabel = RECORD_LABELS[ctype] || ctype;
					var cDel = resultsMap[ctype]
						? "Deleted: " + resultsMap[ctype].d
						: "";
					var cFail = resultsMap[ctype]
						? "Failed: " +
							resultsMap[ctype].f +
							(Number(resultsMap[ctype].s) > 0
								? "<br>Skipped: " + resultsMap[ctype].s
								: "")
						: "";
					var cHasFail =
						resultsMap[ctype] && Number(resultsMap[ctype].f) > 0;
					typeListHtml +=
						'<div class="type-item ' +
						(cHasFail ? "type-warn" : "type-done") +
						'"><span class="type-name">' +
						cLabel +
						'</span><span class="type-del">' +
						cDel +
						'</span><span class="type-fail' +
						(cHasFail ? " has-fail" : "") +
						'">' +
						cFail +
						'</span><span class="type-badge ' +
						(cHasFail ? "badge-warn" : "badge-done") +
						'">Completed</span></div>';
				}
			}
			// Current type (counts filled in by the client on completion)
			typeListHtml +=
				'<div class="type-item type-current"><span class="type-name">' +
				recordLabel +
				'</span><span class="type-del" id="curDel"></span><span class="type-fail" id="curFail"></span><span class="type-badge badge-current">Processing</span></div>';
			// Remaining types
			for (var r = 0; r < remainingArr.length; r++) {
				if (remainingArr[r]) {
					typeListHtml +=
						'<div class="type-item type-pending"><span class="type-name">' +
						(RECORD_LABELS[remainingArr[r]] || remainingArr[r]) +
						'</span><span class="type-del"></span><span class="type-fail"></span><span class="type-badge badge-pending">Pending</span></div>';
				}
			}
			typeListHtml += "</div></div>";
		}

		// Build hidden form for chain submissions
		var chainFormHtml = "";
		if (isChain && chainRemaining) {
			var remainingArr = chainRemaining.split(",");
			var nextType = remainingArr[0];
			var newRemaining = remainingArr.slice(1).join(",");
			var newCompleted = chainCompleted
				? chainCompleted + "," + recordType
				: recordType;

			chainFormHtml +=
				'<form id="chainForm" method="POST" action="' +
				suiteletUrl +
				'">';
			chainFormHtml +=
				'<input type="hidden" name="custpage_recordtype" value="' +
				nextType +
				'">';
			chainFormHtml +=
				'<input type="hidden" name="custpage_subsidiary" value="' +
				(chainInfo.subsidiaryId || "") +
				'">';
			chainFormHtml +=
				'<input type="hidden" name="custpage_externalid" value="' +
				chainInfo.externalIdMode +
				'">';
			chainFormHtml +=
				'<input type="hidden" name="custpage_source" value="' +
				escapeHtml(chainInfo.source) +
				'">';
			chainFormHtml +=
				'<input type="hidden" name="custpage_datefilter" value="' +
				chainInfo.dateFilter +
				'">';
			chainFormHtml +=
				'<input type="hidden" name="custpage_trandatefrom" value="' +
				chainInfo.tranDateFrom +
				'">';
			chainFormHtml +=
				'<input type="hidden" name="custpage_trandateto" value="' +
				chainInfo.tranDateTo +
				'">';
			chainFormHtml +=
				'<input type="hidden" name="custpage_createddatefrom" value="' +
				chainInfo.createdDateFrom +
				'">';
			chainFormHtml +=
				'<input type="hidden" name="custpage_createddateto" value="' +
				chainInfo.createdDateTo +
				'">';
			chainFormHtml +=
				'<input type="hidden" name="custpage_chain_remaining" value="' +
				newRemaining +
				'">';
			chainFormHtml +=
				'<input type="hidden" name="custpage_chain_total" value="' +
				chainInfo.total +
				'">';
			chainFormHtml +=
				'<input type="hidden" name="custpage_chain_index" value="' +
				(chainInfo.index + 1) +
				'">';
			chainFormHtml +=
				'<input type="hidden" name="custpage_chain_completed" value="' +
				newCompleted +
				'">';
			chainFormHtml +=
				'<input type="hidden" name="custpage_acc_deleted" id="accDeletedField" value="">';
			chainFormHtml +=
				'<input type="hidden" name="custpage_acc_failed" id="accFailedField" value="">';
			chainFormHtml +=
				'<input type="hidden" name="custpage_acc_skipped" id="accSkippedField" value="">';
			chainFormHtml +=
				'<input type="hidden" name="custpage_acc_results" id="accResultsField" value="">';
			chainFormHtml += "</form>";
		}

		var titleText = isChain
			? "Deleting Records (" + chainIndex + "/" + chainTotal + ")"
			: "Deleting Records";
		var subtitleText = isChain
			? "Currently processing: " + recordLabel
			: "Record Type: " + recordLabel;

		var html =
			"<!DOCTYPE html>" +
			"<html><head>" +
			'<meta charset="UTF-8">' +
			"<title>Delete Records</title>" +
			"<style>" +
			"body { font-family: Arial, sans-serif; margin: 40px; background-color: #f5f5f5; }" +
			".container { max-width: 550px; margin: 0 auto; background: white; padding: 30px; border-radius: 8px; box-shadow: 0 2px 8px rgba(0,0,0,0.1); }" +
			"h2 { margin-top: 0; color: #333; text-align: center; }" +
			".record-type { text-align: center; color: #666; margin-bottom: 25px; }" +
			".progress-container { margin: 25px 0; }" +
			".progress-bar { width: 100%; height: 28px; background-color: #e0e0e0; border-radius: 14px; overflow: hidden; }" +
			".progress-fill { height: 100%; background-color: #4CAF50; transition: width 0.3s ease; border-radius: 14px; }" +
			".progress-text { text-align: center; margin-top: 10px; font-size: 18px; font-weight: bold; color: #333; }" +
			".status { padding: 12px; border-radius: 4px; margin: 20px 0; text-align: center; font-size: 15px; }" +
			".status-starting { background: #fff3e0; color: #e65100; }" +
			".status-progress { background: #e3f2fd; color: #1565c0; }" +
			".status-complete { background: #e8f5e9; color: #2e7d32; }" +
			".status-failed { background: #ffebee; color: #c62828; }" +
			".btn { display: block; width: 100%; padding: 12px; background-color: #1976d2; color: white; text-decoration: none; border-radius: 4px; text-align: center; margin-top: 20px; box-sizing: border-box; }" +
			".btn:hover { background-color: #1565c0; }" +
			".btn-disabled { background-color: #ccc; cursor: not-allowed; pointer-events: none; }" +
			".note { font-size: 12px; color: #888; margin-top: 15px; text-align: center; }" +
			".summary-box { display: none; margin: 18px 0 0; padding: 14px 16px; border-radius: 6px; background: #eef7f0; border: 1px solid #cfe8d4; text-align: center; font-size: 16px; color: #333; }" +
			".summary-box .s-deleted { color: #2e7d32; font-weight: 700; }" +
			".summary-box .s-failed-has { color: #c62828; font-weight: 700; }" +
			".summary-box .s-failed-none { color: #2e7d32; font-weight: 700; }" +
			".chain-progress { margin: 20px 0; padding: 15px; background: #fafafa; border-radius: 6px; border: 1px solid #e0e0e0; }" +
			".chain-progress h3 { margin: 0 0 12px 0; font-size: 14px; color: #555; }" +
			".type-list { display: flex; flex-direction: column; gap: 6px; }" +
			".type-item { padding: 8px 12px; border-radius: 4px; font-size: 13px; display: flex; align-items: center; }" +
			".type-name { flex: 0 0 190px; padding-right: 10px; line-height: 1.35; overflow-wrap: break-word; }" +
			".type-del { flex: 0 0 105px; font-size: 12px; font-weight: normal; }" +
			".type-fail { flex: 0 0 90px; font-size: 12px; font-weight: normal; }" +
			".type-done { background: #e8f5e9; color: #333; }" +
			".type-current { background: #e3f2fd; color: #1565c0; font-weight: bold; }" +
			".type-pending { background: #f5f5f5; color: #999; }" +
			".type-warn { background: #fff8e1; color: #333; }" +
			".type-fail.has-fail { color: #c62828; font-weight: 600; }" +
			".type-badge { font-size: 11px; padding: 2px 8px; border-radius: 10px; font-weight: 600; margin-left: auto; }" +
			".badge-done { background: #c8e6c9; color: #2e7d32; }" +
			".badge-current { background: #bbdefb; color: #1565c0; }" +
			".badge-pending { background: #e0e0e0; color: #999; }" +
			".badge-warn { background: #ffe0b2; color: #8a6d00; }" +
			"</style>" +
			"</head><body>" +
			'<div class="container">' +
			'<h2 id="titleText">' +
			titleText +
			"</h2>" +
			'<div class="record-type" id="subtitleText">' +
			subtitleText +
			"</div>" +
			(sourceId
				? '<div class="record-type">Source ID: ' +
					escapeHtml(sourceId) +
					"</div>"
				: "") +
			'<div class="progress-container">' +
			'<div class="progress-bar"><div class="progress-fill" id="progressFill" style="width: 0%"></div></div>' +
			'<div class="progress-text" id="progressText">0%</div>' +
			"</div>" +
			'<div class="status status-starting" id="statusBox">Starting...</div>' +
			'<div class="summary-box" id="summaryBox"></div>' +
			typeListHtml +
			chainFormHtml +
			'<a class="btn btn-disabled" id="backBtn" href="' +
			suiteletUrl +
			'">Back to Form</a>' +
			'<div class="note" id="noteText">Please wait while records are being deleted...</div>' +
			"</div>" +
			"<script>" +
			'var taskId = "' +
			taskId +
			'";' +
			'var suiteletUrl = "' +
			suiteletUrl +
			'";' +
			"var hasChainRemaining = " +
			(isChain && chainRemaining ? "true" : "false") +
			";" +
			"var isChain = " +
			(isChain ? "true" : "false") +
			";" +
			"var chainTotal = " +
			chainTotal +
			";" +
			"var accDeleted = " +
			accDeleted +
			";" +
			"var accFailed = " +
			accFailed +
			";" +
			"var accSkipped = " +
			accSkipped +
			";" +
			"var accResults = " +
			JSON.stringify(accResults) +
			";" +
			"var currentRecordType = " +
			JSON.stringify(recordType) +
			";" +
			"var refreshInterval = null;" +
			"var isComplete = false;" +
			"var maxPercent = 0;" +
			"function checkStatus() {" +
			"  if (isComplete) return;" +
			'  fetch(suiteletUrl + "&action=checkstatus&taskId=" + encodeURIComponent(taskId))' +
			"    .then(function(r) { return r.json(); })" +
			"    .then(function(data) {" +
			"      if (isComplete) return;" +
			'      var statusBox = document.getElementById("statusBox");' +
			'      var progressFill = document.getElementById("progressFill");' +
			'      var progressText = document.getElementById("progressText");' +
			'      var backBtn = document.getElementById("backBtn");' +
			'      var noteText = document.getElementById("noteText");' +
			'      if (data.status === "PENDING") {' +
			'        statusBox.className = "status status-starting";' +
			'        statusBox.textContent = "Starting...";' +
			'        progressText.textContent = "0%";' +
			'      } else if (data.status === "PROCESSING") {' +
			'        statusBox.className = "status status-progress";' +
			"        var total = data.totalReduce || 0;" +
			"        var pending = data.pendingReduce || 0;" +
			"        if (total > 0) {" +
			"          var done = total - pending; if (done < 0) { done = 0; }" +
			"          var pct = Math.round((done / total) * 100);" +
			"          if (pct > 99) { pct = 99; }" +
			"          if (pct > maxPercent) { maxPercent = pct; }" +
			'          progressFill.style.width = maxPercent + "%";' +
			'          progressText.textContent = maxPercent + "%";' +
			'          statusBox.textContent = "Deleting: " + done.toLocaleString() + " of " + total.toLocaleString() + " records";' +
			"        } else {" +
			'          statusBox.textContent = "Scanning records...";' +
			'          progressFill.style.width = "5%";' +
			'          progressText.textContent = "";' +
			"        }" +
			'      } else if (data.status === "COMPLETE") {' +
			'        statusBox.className = "status status-complete";' +
			'        progressFill.style.width = "100%";' +
			'        progressText.textContent = "100%";' +
			"        isComplete = true;" +
			"        clearInterval(refreshInterval);" +
			"        var runDeleted = (typeof data.deleted === 'number') ? data.deleted : null;" +
			"        var runFailed = (typeof data.failed === 'number') ? data.failed : 0;" +
			"        var runSkipped = (typeof data.skipped === 'number') ? data.skipped : 0;" +
			"        var totSkipped = accSkipped + runSkipped;" +
			"        var totDeleted = accDeleted + (runDeleted || 0);" +
			"        var totFailed = accFailed + (runFailed || 0);" +
			"        var haveCounts = (runDeleted !== null);" +
			"        var showSummary = function(label) {" +
			"          var sb = document.getElementById('summaryBox');" +
			"          if (!sb || !haveCounts) return;" +
			"          var failClass = totFailed > 0 ? 's-failed-has' : 's-failed-none';" +
			"          sb.style.display = 'block';" +
			"          sb.innerHTML = (label ? '<b>' + label + '</b> &mdash; ' : '') + '<span class=\"s-deleted\">Deleted: ' + totDeleted.toLocaleString() + '</span> &nbsp;&middot;&nbsp; <span class=\"' + failClass + '\">Failed: ' + totFailed.toLocaleString() + '</span>';" +
			"          if (totSkipped > 0) {" +
			"            sb.innerHTML += ' &nbsp;&middot;&nbsp; <b>Skipped: ' + totSkipped.toLocaleString() + '</b><div class=\"note\">Skipped customers have a sub-customer or contact that is not from this source. See Customer Skipped in the script log.</div>';" +
			"          }" +
			"        };" +
			"        var runEntry = currentRecordType + ':' + (runDeleted || 0) + ':' + (runFailed || 0) + ':' + runSkipped;" +
			"        var newResults = accResults ? (accResults + '|' + runEntry) : runEntry;" +
			"        var curHasFail = (runFailed || 0) > 0;" +
			"        var cd = document.getElementById('curDel');" +
			"        var cf2 = document.getElementById('curFail');" +
			"        if (haveCounts) {" +
			"          if (cd) { cd.textContent = 'Deleted: ' + (runDeleted || 0).toLocaleString(); }" +
			"          if (cf2) { cf2.textContent = 'Failed: ' + (runFailed || 0).toLocaleString(); if (runSkipped > 0) { cf2.innerHTML += '<br>Skipped: ' + runSkipped.toLocaleString(); } if (curHasFail) { cf2.className = 'type-fail has-fail'; } }" +
			"        }" +
			"        var curItem = document.querySelector('.type-current');" +
			"        if (curItem) {" +
			"          curItem.className = curHasFail ? 'type-item type-warn' : 'type-item type-done';" +
			"          var badge = curItem.querySelector('.type-badge');" +
			"          if (badge) { badge.className = curHasFail ? 'type-badge badge-warn' : 'type-badge badge-done'; badge.textContent = 'Completed'; }" +
			"        }" +
			"        if (hasChainRemaining) {" +
			'          statusBox.textContent = "Completed — submitting next type...";' +
			"          noteText.textContent = 'Moving to next record type...';" +
			"          var af = document.getElementById('accDeletedField'); if (af) { af.value = totDeleted; }" +
			"          var ff = document.getElementById('accFailedField'); if (ff) { ff.value = totFailed; }" +
			"          var kf = document.getElementById('accSkippedField'); if (kf) { kf.value = totSkipped; }" +
			"          var rf = document.getElementById('accResultsField'); if (rf) { rf.value = newResults; }" +
			"          setTimeout(function() {" +
			'            document.getElementById("chainForm").submit();' +
			"          }, 1500);" +
			"        } else {" +
			'          statusBox.textContent = "Completed";' +
			'          backBtn.className = "btn";' +
			"          noteText.textContent = 'You can now start a new deletion.';" +
			"          showSummary(isChain ? 'Total' : '');" +
			"          if (isChain) {" +
			"            document.getElementById('titleText').textContent = (totFailed > 0 || totSkipped > 0) ? 'Deletion Complete' : 'All Records Deleted';" +
			"            document.getElementById('subtitleText').textContent = (totFailed > 0) ? ('All ' + chainTotal + ' record types processed \\u2014 ' + totFailed.toLocaleString() + ' record(s) could not be deleted') : ('All ' + chainTotal + ' record types processed successfully');" +
			"            var cpt = document.getElementById('chainProgressTitle');" +
			"            if (cpt) { cpt.textContent = 'All ' + chainTotal + ' of ' + chainTotal + ' Completed'; }" +
			"          }" +
			"        }" +
			'      } else if (data.status === "FAILED") {' +
			'        statusBox.className = "status status-failed";' +
			'        statusBox.textContent = "Failed";' +
			"        isComplete = true;" +
			'        backBtn.className = "btn";' +
			'        noteText.textContent = "Task failed. Check script logs for details.";' +
			"        clearInterval(refreshInterval);" +
			"      }" +
			"    })" +
			"    .catch(function(e) { });" +
			"}" +
			"checkStatus();" +
			"refreshInterval = setInterval(checkStatus, 1000);" +
			"</script>" +
			"</body></html>";

		context.response.write(html);
	}

	// Subsidiary is a OneWorld-only concept. On a standard account no record has
	// a subsidiary field, so filtering by it raises a search error rather than
	// returning nothing. Every subsidiary-related behaviour hangs off this check.
	// On failure we assume OneWorld: keeping the filter is the safe direction,
	// since dropping it would widen a deletion to every subsidiary.
	function isOneWorldAccount() {
		try {
			return runtime.isFeatureInEffect({ feature: "SUBSIDIARIES" });
		} catch (e) {
			log.error("OneWorld feature check failed - assuming OneWorld", e);
			return true;
		}
	}

	function loadSubsidiaries() {
		var subsidiaries = [];

		try {
			var subsidiarySearch = search.create({
				type: search.Type.SUBSIDIARY,
				filters: [["isinactive", "is", "F"]],
				columns: [
					search.createColumn({ name: "internalid" }),
					search.createColumn({
						name: "name",
						sort: search.Sort.ASC,
					}),
				],
			});

			subsidiarySearch.run().each(function (result) {
				subsidiaries.push({
					id: result.getValue("internalid"),
					name: result.getValue("name"),
				});
				return true;
			});
		} catch (e) {
			log.error("Error loading subsidiaries", e);
		}

		return subsidiaries;
	}

	return { onRequest: onRequest };
});
