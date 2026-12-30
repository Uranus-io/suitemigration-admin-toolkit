# SuiteMigration Admin Toolkit: Deployment Guide

How to install the toolkit in your NetSuite account, and how to use it once it's in. Budget about fifteen minutes for setup if you've deployed NetSuite scripts before.

---

## 1. Overview

Two scripts do the work.

| Script | Type | Purpose |
|--------|------|---------|
| `SuiteMigration_AdminToolkit_SuiteLet.js` | Suitelet | The user interface. Pick a subsidiary, External ID criteria, optional source, record type and date filter, confirm, then watch it run |
| `SuiteMigration_AdminToolkit_MapReduce.js` | Map/Reduce | Does the deleting, in the background |

The Suitelet takes what you selected and hands it to the Map/Reduce as eight script parameters. The Map/Reduce turns those into a saved search and deletes what it finds. While that happens the Suitelet polls the task status, which is how you get live progress and the deleted and failed counts at the end.

> ⚠️ **Deletions are permanent and cannot be undone.** Test in a Sandbox account before you run this in Production.

---

## 2. Upload Script Files

1. Go to **Documents > Files > SuiteScripts**
2. Click **Add File** and upload both:
   - `SuiteMigration_AdminToolkit_SuiteLet.js`
   - `SuiteMigration_AdminToolkit_MapReduce.js`

## 3. Create the Map/Reduce Script

1. Go to **Customization > Scripting > Scripts > New**
2. Select `SuiteMigration_AdminToolkit_MapReduce.js`
3. Click **Create Script Record**
4. Fill in:
   - **Name:** `SuiteMigration Admin Toolkit - Delete Records`, or whatever you like
   - **ID:** `_sm_toolkit_delete_mr`. **This one is mandatory.** The code looks for it by name

> **Watch out:** enter IDs **without** the `customscript_` or `custscript_` prefix. NetSuite adds that itself.

---

## 4. Add Script Parameters

Open the **Parameters** subtab and add all eight. Every one is **Free-Form Text**.

| # | Label *(any preferred name)* | ID **(Mandatory)** | Type | Purpose |
|---|------------------------------|--------------------|------|---------|
| 1 | Record Type | `_sm_recordtype` | Free-Form Text | Which record type to delete |
| 2 | Subsidiary | `_sm_subsidiary` | Free-Form Text | Internal ID of the target subsidiary (left empty on non-OneWorld accounts) |
| 3 | External ID | `_sm_externalid` | Free-Form Text | External ID criteria (`all` / `populated` / `blank` / `sm_match`) |
| 4 | Transaction Date From | `_sm_trandate_from` | Free-Form Text | Optional start of transaction date range |
| 5 | Transaction Date To | `_sm_trandate_to` | Free-Form Text | End of transaction date range |
| 6 | Created Date From | `_sm_createddate_from` | Free-Form Text | Optional start of creation date range |
| 7 | Created Date To | `_sm_createddate_to` | Free-Form Text | End of creation date range |
| 8 | Source | `_sm_source` | Free-Form Text | Source ID to limit the deletion to (`*` means every source) |

Click **Save**.

### Updating an existing install

The **Source** parameter (`_sm_source`) was added after the first release. If you already have the toolkit installed:

1. Open the Map/Reduce script record and add parameter 8 from the table above
2. Replace **both** script files. Never update only one: an older Map/Reduce ignores the Source ID and would delete every source's records

Until the parameter exists, deletion is disabled, even if you don't use the Source ID field.

---

## 5. Deploy the Map/Reduce Script

1. Open the Map/Reduce script record
2. Click **Deploy Script**
3. Set:
   - **Title:** `Delete Records Deployment`, or anything
   - **ID:** `_sm_toolkit_delete_mr`. **Mandatory**, same reason as above
   - **Log Level:** Debug
   - **Status:** Testing
   - **Execute As Role:** Administrator, or another role that can delete these records
4. Click **Save**

---

## 6. Create the Suitelet Script

1. Go to **Customization > Scripting > Scripts > New**
2. Select `SuiteMigration_AdminToolkit_SuiteLet.js`
3. Click **Create Script Record**
4. Fill in:
   - **Name:** `SuiteMigration Admin Toolkit`, or anything
   - **ID:** `_sm_toolkit_suitelet`, or any ID you like. Nothing in the code refers to it
5. Click **Save**

---

## 7. Deploy the Suitelet Script

1. Open the Suitelet script record
2. Click **Deploy Script**
3. Set:
   - **Title:** `SuiteMigration Admin Toolkit`, or anything
   - **ID:** `_sm_toolkit_suitelet_deploy`, or any ID
   - **Log Level:** Debug
   - **Status:** Released
   - **Execute As Role:** Administrator, or another appropriate role
   - **Audience > Roles:** Administrator
4. Click **Save**

---

## 8. Using the Toolkit

Open the Suitelet deployment record, copy the **External URL** (the Internal URL works too), and open it in your browser.

You get two tabs:

| Tab | Contents |
|-----|----------|
| **Delete Records** | The deletion form |
| **About SuiteMigration** | Product information and links |

### On the Delete Records tab

**Step 1: Subsidiary** *(required on OneWorld accounts)*
Pick the target subsidiary. Only active ones are listed.

Subsidiaries only exist on NetSuite OneWorld. On a standard account the field
isn't shown and isn't required, and no subsidiary filter gets applied. Every
other filter works the same way.

**Step 2: External ID** *(required)*
This decides which records to target, based on their External ID.

| Option | Deletes |
|--------|---------|
| All records (Blank + All populated values) | Every record, with or without an External ID |
| All populated values | Records that have an External ID (any value) |
| Blank | Records with no External ID |
| All populated values that match SuiteMigration | Records whose External ID matches the SuiteMigration format |

**Source ID** *(optional)*
Use this when records from more than one SuiteMigration source are in the same subsidiary and you only want to delete one source's records. Leave it blank to include every source.

To find the ID, open any record that came from that source and look at its External ID. The Source ID is everything before the first double underscore (`__`). For `1111__55__txn_901`, enter `1111`. Enter it exactly, including upper and lower case. See §10 for what it does and doesn't match.

**Step 3: Record Type** *(required)*
One record type, or a group option. See §9.

**Step 4: Date Filter** *(required)*

| Option | Behaviour |
|--------|-----------|
| **Created Date** *(default)* | Filters by the date each record was created. Works for every record type |
| **Transaction Date** | Filters by transaction date. Transaction types only |
| **All Dates** | No date filtering. Deletes every matching record |

A few rules apply once you pick a date range. The **To** date is required. The **From** date isn't, so leave it blank to delete everything up to and including the To date. Both ends are inclusive. The date fields show a format hint that follows your account's date preference, so you'll see either `MM/DD/YYYY` or `DD/MM/YYYY`.

**Step 5: Preview Deletion**
The **Preview Deletion** button stays greyed out until you've chosen a Subsidiary (OneWorld only), an External ID option and a Record Type, plus a To date if you picked a date range.

Clicking it opens a confirmation modal. The modal restates your criteria, the subsidiary, record type, External ID option, source and dates, and warns you that this cannot be undone. It doesn't list the individual records. From there, **Cancel** closes it and deletes nothing, **Delete Records** starts the job.

**Step 6: Progress**
The Map/Reduce runs in the background while the page reports on it. You'll see `Scanning records...` while the search runs, then `Deleting: 8,400 of 20,000 records` with a percentage based on how many records have actually been processed. When it finishes you get a summary line with the total deleted and the total failed, with failures in red. If a Source ID was entered and some customers were left in place, you also see how many were skipped.

Group options add a bit more:

- Which record type is being processed right now
- A per-type list, each with its own deleted and failed counts and a status of Completed, Processing or Pending
- Failed counts turn red, so you can trace a problem to the exact type
- Types run one at a time in dependency order, payments before invoices, transactions before entities

---

## 9. Supported Record Types

### Group options

| Option | Expands to |
|--------|-----------|
| **All Records** | All transactions (below) + Projects, Customers, Vendors, Employees, Items |
| **All Entities (Customers, Vendors, Employees, Items, Projects)** | Projects, Customers, Vendors, Employees, Items |
| **All Transactions (including Journal Entries)** | Deposits, Customer Payments, Credit Memos, Invoices, Cash Refunds, Cash Sales, Vendor Payments, Vendor Credits, Vendor Bills, Purchase Orders, Checks, Cash Expenses, Credit Card Refunds, Credit Card Charges, Transfers, Journal Entries, Journal Entries matching SuiteMigration Trial Balance push |

### Individual record types

**Entities.** Created Date filtering only, there's no transaction date to filter on.

| Label | Internal value |
|-------|----------------|
| Customers | `customer` |
| Vendors | `vendor` |
| Employees | `employee` |
| Items | `item` |
| Projects | `job` |

**Transactions.** These support both Created Date and Transaction Date.

| Label | Internal value |
|-------|----------------|
| Invoices | `invoice` |
| Customer Payments | `customerpayment` |
| Credit Memos | `creditmemo` |
| Vendor Bills | `vendorbill` |
| Vendor Payments | `vendorpayment` |
| Vendor Credits | `vendorcredit` |
| Checks | `check` |
| Deposits | `deposit` |
| Cash Sales | `cashsale` |
| Cash Refunds | `cashrefund` |
| Cash Expenses | `cashexpense` |
| Credit Card Charges | `creditcardcharge` |
| Credit Card Refunds | `creditcardrefund` |
| Purchase Orders | `purchaseorder` |
| Transfers | `transfer` |
| Journal Entries | `journalentry` |
| Journal Entries matching SuiteMigration Trial Balance push | `journalentry_sm` |

---

## 10. Record Selection Criteria

Filters combine with **AND**, so a record has to satisfy every condition that applies before it's deleted:

```
Subsidiary                              (OneWorld accounts only)
AND  Date filter                        (if Created Date or Transaction Date is selected)
AND  Record-type-specific condition     (only for the special types below)
AND  External ID condition              (unless "All records" is selected)
AND  Source                             (if a Source ID is entered)
```

### External ID conditions

| Option | Filter applied |
|--------|----------------|
| All records (Blank + All populated values) | *(none)* |
| All populated values | `externalid IS NOT NULL` |
| Blank | `externalid IS NULL` |
| All populated values that match SuiteMigration | External ID matches the SuiteMigration format: `{org_id}__{source_id}__{prefix}_{id}` with prefixes `cmp_` / `txn_` / `itm_`, or begins with `sm_net` / `sm_rebuild` / `sm_manual` |

### Source

With a Source ID entered, only records whose External ID starts with exactly that ID followed by `__` are deleted. `1111` doesn't match `11112__…`.

- Records with no External ID don't belong to any source, so they are never deleted. The **Blank** option can't be combined with a Source ID
- **Journal Entries matching SuiteMigration Trial Balance push** aren't deleted. Their External IDs carry the migration ID instead of the Source ID, so the toolkit can't tell which source they belong to
- Two migrations from the same source company share a Source ID, so this can't separate them
- A record merged between sources keeps one External ID and counts as the source that ID starts with

### Special record types

Three of the types in the dropdown aren't NetSuite record types at all. They're Checks or Journal Entries picked out by a SuiteMigration External ID pattern.

| Toolkit record type | Stored in NetSuite as | Identified by External ID |
|---------------------|-----------------------|---------------------------|
| Cash Expenses | Check | ends with `__cex_chk` |
| Transfers | Journal Entry | ends with `__trf_jrn` |
| Journal Entries matching SuiteMigration Trial Balance push | Journal Entry | contains `sm_net` / `sm_rebuild` / `sm_manual` |

So that they don't overlap, the plain types exclude them:

| Record type | Also excludes |
|-------------|---------------|
| Checks | External IDs ending `__cex_chk` |
| Journal Entries | External IDs ending `__trf_jrn`, and those containing `sm_net` / `sm_rebuild` / `sm_manual` |

> **Note:** these three types are defined by having a SuiteMigration External ID, so choosing **Blank** with any of them returns nothing. That's correct, not a bug. A record with no External ID can't be one of them.

### Date filtering details

- Only one date range applies at a time, whichever you chose in the **Date Filter** dropdown
- **Transaction Date** covers transaction types only. Entity types don't offer it, and in a group deletion they quietly fall back to **Created Date**
- **Created Date** searches `datecreated` for entities and transactions, but `created` for items
- The **From** date is optional. Leave it blank to delete everything up to and including the **To** date
- Both ends of a range are inclusive

### Cascade behaviour

Deleting a **Customer** takes its sub-customers and their contacts with it, working from the deepest level up. It also clears the vendor, employee and subsidiary relationships that would otherwise block the delete. So the records actually removed can outnumber the top-level count in the progress bar. Read this section before you confirm a customer deletion.

With a **Source ID** entered, a customer is only deleted if every sub-customer and contact under it belongs to that source too. If one belongs to another source, or has no External ID, the customer is left unchanged and counted as **skipped**. Its sub-customers from the chosen source are still deleted when they match your filters themselves. `Customer Skipped` entries in the Map/Reduce execution log show each one and the record that caused it.

**Items** are searched across all six item subtypes: Inventory, Non-Inventory, Service, Assembly, Kit and Group.

---

## 11. Required IDs Reference

The code refers to these IDs directly. They **must match exactly** or the tool won't run.

| Item | Enter in NetSuite | Final System ID |
|------|-------------------|-----------------|
| Map/Reduce Script | `_sm_toolkit_delete_mr` | `customscript_sm_toolkit_delete_mr` |
| Map/Reduce Deployment | `_sm_toolkit_delete_mr` | `customdeploy_sm_toolkit_delete_mr` |
| Parameter, Record Type | `_sm_recordtype` | `custscript_sm_recordtype` |
| Parameter, Subsidiary | `_sm_subsidiary` | `custscript_sm_subsidiary` |
| Parameter, External ID | `_sm_externalid` | `custscript_sm_externalid` |
| Parameter, Transaction Date From | `_sm_trandate_from` | `custscript_sm_trandate_from` |
| Parameter, Transaction Date To | `_sm_trandate_to` | `custscript_sm_trandate_to` |
| Parameter, Created Date From | `_sm_createddate_from` | `custscript_sm_createddate_from` |
| Parameter, Created Date To | `_sm_createddate_to` | `custscript_sm_createddate_to` |
| Parameter, Source | `_sm_source` | `custscript_sm_source` |

> The Suitelet's own script and deployment IDs are **not** in the code, so use whatever you want for those.

---

## 12. Troubleshooting

| Symptom | Likely cause |
|---------|--------------|
| *"Script not found"*, or the task never submits | The Map/Reduce **Script ID** or **Deployment ID** doesn't match §11 |
| Red banner *"Deletion is disabled — N Map/Reduce script parameters are missing"*, and **Preview Deletion** stays greyed out | The listed parameters don't exist on the Map/Reduce script record, or exist under a different ID. Add each one on the **Parameters** subtab (§4) using the ID shown in the banner, or correct the ID, then reload the page. Common after an update that added a parameter |
| Red banner *"Map/Reduce deployment not found"* | The Map/Reduce **Deployment ID** doesn't match §11 |
| *"Missing value for script parameter: custscript_sm_…"* in the Map/Reduce execution log | The named parameter reached the Map/Reduce empty. Usually its ID doesn't match §11. If the Suitelet showed no banner, check the parameter on the script record anyway: the Suitelet skips its check when the user's role can't view script deployments |
| *"A delete task is already running"* | An earlier Map/Reduce deployment is still going. Wait for it |
| Progress finishes but no **Deleted / Failed** counts appear | The counts travel via `N/cache`, and the page fell back to a plain "Completed" message. The numbers are still in the Map/Reduce execution log, under the `Summary` audit entry |
| Deletion returns 0 records | Check your filter combination. **Blank** External ID with Cash Expenses, Transfers or SM Trial Balance JEs matches nothing by design (see §10). If you entered a **Source ID**, check it against the External ID of a record from that source, including upper and lower case |
| Records fail to delete | Almost always a dependent record or reference blocking the delete. Look for `Delete Failed` entries in the Map/Reduce execution log |
| A journal entry linked to another one still fails to delete | Journal entries that fail because another transaction links to them are retried once the rest of the run is done, so one whose linked partner was deleted in the same run goes through. `JE Retry Deleted` entries in the execution log show which ones. If one still fails, its partner usually isn't in your selection, so widen the filters to include it |

### Modules used

Both scripts stick to standard NetSuite modules. Nothing external.

- **Suitelet:** `N/ui/serverWidget`, `N/task`, `N/log`, `N/search`, `N/url`, `N/runtime`, `N/format`, `N/cache`, `N/https`, `N/record`
- **Map/Reduce:** `N/search`, `N/record`, `N/runtime`, `N/log`, `N/cache`

---

*SuiteMigration Admin Toolkit · Publisher: SuiteMigration · Provided "AS IS" without warranty of any kind.*
