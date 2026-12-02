import { GraphQLError } from 'graphql';
import { JSONResolver } from 'graphql-scalars';
import ExcelJS from 'exceljs';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import saveData from '../../utils/db/saveData.js';
import { db } from '../../config/config.js';
import checkPermission from '../../helpers/checkPermission.js';
import hasPermission from '../../helpers/hasPermission.js';
import saveUpload from '../../helpers/saveUpload.js';
import { notifyUser } from '../../helpers/notifications.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// ─── Program closure ───────────────────────────────────────────────────────
// At the end of the year a program is closed (status 'closed'). Before that,
// every requisition on it must be finished: its accountability closed, or the
// requisition rejected (never funded). A closed program is read-only.

// Stored requisition status -> label shown to people.
const REQUISITION_STATUS_LABEL = { Accepted: 'Approved', Approved: 'Authorized' };

const closureBlockerReason = (requisitionStatus, accountabilityStatus) => {
  switch (requisitionStatus) {
    case 'Pending':
    case 'Amended':
      return 'Waiting for Finance approval';
    case 'Accepted':
      return 'Waiting for Country Coordinator authorization';
    case 'Amendment Requested':
      return 'Returned to the requester for amendment';
    case 'Halted':
      return 'Requisition is halted';
    default:
      break;
  }
  switch (accountabilityStatus) {
    case 'Draft':
      return 'Accountability started but not submitted';
    case 'Pending':
      return 'Accountability submitted, waiting for review';
    case 'Amend':
      return 'Accountability returned for more information';
    case 'Amended':
      return 'Amended accountability waiting for review';
    default:
      return 'Accountability not submitted yet';
  }
};

// Which of the program's requisitions are finished and which still block closure.
const getProgramClosureCheck = async (programId, executor = db) => {
  const [[program]] = await executor.execute(
    `SELECT id, name, status FROM programs WHERE id = ? AND deleted = 0 LIMIT 1`,
    [programId]
  );
  if (!program) {
    throw new GraphQLError('Program not found.', { extensions: { code: 'NOT_FOUND' } });
  }

  const [rows] = await executor.execute(
    `SELECT r.id, r.requisition_no, r.title, r.status, r.total_requested_amount, u.name AS requested_by_name,
            (SELECT COUNT(*) FROM accountability_records a
              WHERE a.requisition_id = r.id AND a.status = 'Closed') AS closed_accountabilities,
            (SELECT a.status FROM accountability_records a
              WHERE a.requisition_id = r.id
              ORDER BY a.updated_at DESC, a.id DESC LIMIT 1) AS latest_accountability_status
     FROM requisitions r
     LEFT JOIN users u ON u.id = r.requested_by
     WHERE r.program_id = ? AND r.deleted = 0
     ORDER BY r.created_at ASC`,
    [programId]
  );

  let closedRequisitions = 0;
  let rejectedRequisitions = 0;
  const blockers = [];
  for (const row of rows) {
    if (row.status === 'Rejected') {
      rejectedRequisitions += 1;
      continue;
    }
    // Closing an accountability marks its requisition Closed; requisitions brought
    // over from the old system only have the closed accountability, so accept either.
    if (row.status === 'Closed' || Number(row.closed_accountabilities) > 0) {
      closedRequisitions += 1;
      continue;
    }
    blockers.push({
      requisitionId: String(row.id),
      requisitionNo: row.requisition_no || null,
      title: row.title,
      status: row.status,
      statusLabel: REQUISITION_STATUS_LABEL[row.status] || row.status,
      accountabilityStatus: row.latest_accountability_status || null,
      requestedByName: row.requested_by_name || null,
      amount: Number(row.total_requested_amount || 0),
      reason: closureBlockerReason(row.status, row.latest_accountability_status)
    });
  }

  const alreadyClosed = program.status === 'closed';
  return {
    programId: String(program.id),
    programName: program.name,
    alreadyClosed,
    canClose: !alreadyClosed && blockers.length === 0,
    totalRequisitions: rows.length,
    closedRequisitions,
    rejectedRequisitions,
    blockers
  };
};

// Refuse changes to a closed program. Pass a program id, or an activity id with
// { byActivity: true } (budget lines are added per activity).
const assertProgramOpen = async (id, { byActivity = false, executor = db } = {}) => {
  const [[row]] = await executor.execute(
    byActivity
      ? `SELECT p.name, p.status FROM program_activities a
         JOIN program_outputs o ON o.id = a.output_id
         JOIN program_outcomes oc ON oc.id = o.outcome_id
         JOIN programs p ON p.id = oc.program_id
         WHERE a.id = ? LIMIT 1`
      : `SELECT name, status FROM programs WHERE id = ? LIMIT 1`,
    [id]
  );
  if (row?.status === 'closed') {
    throw new GraphQLError(`"${row.name}" is closed, so it can no longer be changed.`, {
      extensions: { code: 'PROGRAM_CLOSED' }
    });
  }
};

// ─── NAD budget template parsing ───────────────────────────────────────────
// Layout of Nad_budget Template.xlsx ("Sheet1"):
//   Rows 1-3: merged header block.
//   Row 4+:   A=Outcome, B=Output, C=Activity, D=Original Budget (unused -
//             we don't track revision history), E=Cost type, F=Units,
//             G=Unit cost, H=Quantity, I=Frequency, J=computed total (unused
//             - we always recompute quantity*frequency*unitCost ourselves).
//   Outcome/Output/Activity are only filled in on the row where they change
//   (an outline, like the source workbook it was modeled on) - every row
//   after that carries the last-seen value forward until the next one. A row
//   only becomes a real budget line once column E (Cost type) has a value.
const BUDGET_TEMPLATE_DATA_START_ROW = 4;

const cellText = (cell) => {
  const raw = cell?.value;
  if (raw === null || raw === undefined) return '';
  if (typeof raw === 'object') {
    if (Array.isArray(raw.richText)) return raw.richText.map((part) => part.text).join('');
    if (raw.result !== undefined) return String(raw.result ?? '');
    if (raw.text !== undefined) return String(raw.text ?? '');
  }
  return String(raw);
};

const cellNumber = (cell) => {
  const text = cellText(cell).trim().replace(/,/g, '');
  if (!text) return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
};

// Names are matched trimmed + case-insensitively when merging an upload into
// the existing structure.
const nameKey = (value) => String(value ?? '').trim().toLowerCase();

const sameNumber = (a, b) => Math.abs(Number(a || 0) - Number(b || 0)) < 0.005;

// ─── Budget reviews ────────────────────────────────────────────────────────
// A program's budget moves Original (0) -> Revision I (1) -> Revision II (2).
// program_budget_lines always holds the CURRENT stage's figures, so every
// calculation uses the latest review. Leaving a stage freezes its figures into
// program_budget_line_revisions (see sql/033_budget_revisions.sql).
const REVISION_LABELS = ['Original', 'Revision I', 'Revision II'];
const MAX_REVISION = REVISION_LABELS.length - 1;
const revisionLabel = (revision) => REVISION_LABELS[Number(revision)] || `Revision ${revision}`;

// Copy every current budget line of the program into the history of `revision`.
const freezeStage = async (connection, programId, revision) => {
  const [result] = await connection.execute(
    `INSERT INTO program_budget_line_revisions
       (budget_line_id, revision, quantity, frequency, unit_price, units, total_amount, has_breakdown, created_at)
     SELECT bl.id, ?, bl.quantity, bl.frequency, bl.unit_price, bl.units, bl.total_amount, 1, NOW()
     FROM program_budget_lines bl
     JOIN program_activities a ON a.id = bl.activity_id AND a.deleted = 0
     JOIN program_outputs o ON o.id = a.output_id AND o.deleted = 0
     JOIN program_outcomes oc ON oc.id = o.outcome_id AND oc.deleted = 0
     WHERE oc.program_id = ? AND bl.deleted = 0
     ON DUPLICATE KEY UPDATE
       quantity = VALUES(quantity), frequency = VALUES(frequency), unit_price = VALUES(unit_price),
       units = VALUES(units), total_amount = VALUES(total_amount), has_breakdown = 1`,
    [revision, programId]
  );
  return result.affectedRows;
};

// Keep the program budget amount of the stage being left (call BEFORE changing
// programs.budget_amount). Also makes sure the Original stage row exists.
const freezeProgramBudget = async (connection, programId, revision) => {
  await connection.execute(
    `INSERT IGNORE INTO program_budget_revisions (program_id, revision, budget_amount, started_by, started_at, note, source)
     SELECT id, 0, budget_amount, created_by, created_at, NULL, 'manual' FROM programs WHERE id = ?`,
    [programId]
  );
  await connection.execute(
    `INSERT INTO program_budget_revisions (program_id, revision, budget_amount, started_at, source)
     SELECT id, ?, budget_amount, NOW(), 'manual' FROM programs WHERE id = ?
     ON DUPLICATE KEY UPDATE budget_amount = COALESCE(program_budget_revisions.budget_amount, VALUES(budget_amount))`,
    [revision, programId]
  );
};

// Record that the program reached `revision`, with the program budget for that stage.
const recordStage = async (connection, { programId, revision, userId, budgetAmount = null, note = null, source = 'manual' }) => {
  await connection.execute(
    `INSERT INTO program_budget_revisions (program_id, revision, budget_amount, started_by, started_at, note, source)
     VALUES (?, ?, ?, ?, NOW(), ?, ?)
     ON DUPLICATE KEY UPDATE budget_amount = VALUES(budget_amount), started_by = VALUES(started_by),
       started_at = VALUES(started_at), note = VALUES(note), source = VALUES(source)`,
    [programId, revision, budgetAmount, userId || null, note, source]
  );
};

// Reads an uploaded budget workbook in either supported layout:
//   - the NAD budget workbook (Budget Revision layout, see parseNadBudgetSheet), or
//   - the older simple template (A=Outcome ... I=Frequency, see parseTemplateSheet).
// Returns { errors, lines, warnings, fileProgramName }.
const parseBudgetWorkbook = async (filePath, programType) => {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(filePath);
  const sheet = workbook.worksheets[0];
  if (!sheet) {
    return { errors: ['The uploaded file has no worksheet.'], lines: [], warnings: [] };
  }

  const nadHeaderRow = findNadHeaderRow(sheet);
  if (nadHeaderRow) return parseNadBudgetSheet(sheet, nadHeaderRow, programType);
  return { warnings: [], ...parseTemplateSheet(sheet, programType) };
};

// ─── NAD budget workbook layout ────────────────────────────────────────────
// The layout NAD keeps its budgets in (e.g. "BUDGET REVISION II 2025"), and the
// layout of the downloadable template built by scripts/buildBudgetTemplate.js:
//   Header rows: F=Cost type, G=Units, H=Unit cost, I=Quantity, J=Frequency,
//                K=computed budget (ignored - we recompute H*I*J).
//   Everything above the "Other direct activity costs ..." row is a summary
//   block (Travels, Investments, ...) whose figures repeat lines further down,
//   so parsing starts after that row and stops at "GRAND TOTAL". Boundaries are
//   found by their text, never by row number.
//   Below the marker:  A only = Outcome, B only = Output, C (not a merged
//   description block) = Activity, any row with a Cost type in F = budget line.
const NAD_START_MARKER = /^\s*other direct activity costs/i;
const NAD_END_MARKER = /grand total/i;
const NAD_FILLER_TEXT = /^\s*(add lines as needed|description of the activity)/i;
const NAD_COLUMNS = { costType: 6, units: 7, unitCost: 8, quantity: 9, frequency: 10, budget: 11 };
// Earlier review totals carried in the workbook: D = Original, E = Revision I.
const NAD_HISTORY_COLUMNS = [
  { revision: 0, column: 4 },
  { revision: 1, column: 5 }
];

// "Revision II" / "Rev 2" -> 2, "Revision I" / "Rev I" -> 1, "Original" -> 0, else null.
const parseStageText = (value) => {
  const text = String(value || '');
  if (/\brev(ision)?\.?\s*(ii|2)\b/i.test(text)) return 2;
  if (/\brev(ision)?\.?\s*(i|1)\b/i.test(text)) return 1;
  if (/\boriginal\b/i.test(text)) return 0;
  return null;
};

// Which review stage the file's unit cost x quantity x frequency figures are:
// the template's "Budget stage" cell, else the Budget column's header text
// (NAD's workbook says "BUDGET REVISION II"), else Original.
const detectFileStage = (sheet, headerRow) => {
  for (let r = 1; r < headerRow; r += 1) {
    const row = sheet.getRow(r);
    for (let col = 1; col <= 12; col += 1) {
      if (/^\s*budget stage\s*:?\s*$/i.test(cellText(row.getCell(col)))) {
        const stage = parseStageText(cellText(row.getCell(col + 1)));
        if (stage !== null) return stage;
      }
    }
  }
  for (let r = headerRow; r <= headerRow + 2; r += 1) {
    const stage = parseStageText(cellText(sheet.getRow(r).getCell(NAD_COLUMNS.budget)));
    if (stage !== null) return stage;
  }
  return 0;
};

const findNadHeaderRow = (sheet) => {
  const scanTo = Math.min(25, Math.max(sheet.actualRowCount || 0, sheet.rowCount || 0));
  for (let rowNumber = 1; rowNumber <= scanTo; rowNumber += 1) {
    const row = sheet.getRow(rowNumber);
    if (
      /cost\s*type/i.test(cellText(row.getCell(NAD_COLUMNS.costType))) &&
      /unit\s*cost/i.test(cellText(row.getCell(NAD_COLUMNS.unitCost)))
    ) {
      return rowNumber;
    }
  }
  return null;
};

// Column-C cells covered by a merge spanning several rows (activity description blocks).
const columnIndex = (letters) =>
  [...letters].reduce((total, ch) => total * 26 + (ch.charCodeAt(0) - 64), 0);

const verticallyMergedCCells = (sheet) => {
  const covered = new Set();
  for (const range of sheet.model?.merges || []) {
    const match = /^([A-Z]+)(\d+):([A-Z]+)(\d+)$/.exec(range);
    if (!match) continue;
    const [, startCol, startRow, endCol, endRow] = match;
    if (Number(endRow) <= Number(startRow)) continue; // single-row merge
    if (columnIndex(startCol) > 3 || columnIndex(endCol) < 3) continue; // doesn't cover column C
    for (let r = Number(startRow); r <= Number(endRow); r += 1) covered.add(r);
  }
  return covered;
};

const parseNadBudgetSheet = (sheet, headerRow, programType) => {
  const errors = [];
  const warnings = [];
  const lastRow = Math.max(sheet.actualRowCount || 0, sheet.rowCount || 0);

  // The program name sits in column A of the title block, above the headers.
  let fileProgramName = null;
  for (let r = 1; r < headerRow && !fileProgramName; r += 1) {
    const text = cellText(sheet.getRow(r).getCell(1)).trim();
    // Skip titles, notes and labels ("Program name:") - the name is the first plain value.
    if (text && !/^(nad\b|budget|year|program name|currency)/i.test(text) && !/:\s*$/.test(text)) {
      fileProgramName = text;
    }
  }

  let startRow = null;
  for (let r = headerRow + 1; r <= lastRow; r += 1) {
    if (NAD_START_MARKER.test(cellText(sheet.getRow(r).getCell(1)))) {
      startRow = r + 1;
      break;
    }
  }
  if (!startRow) {
    return {
      errors: [
        "Couldn't find the \"Other direct activity costs\" row that marks where the activities start. Download the template to see the expected layout.",
      ],
      lines: [],
      warnings,
      fileProgramName,
    };
  }

  const stage = detectFileStage(sheet, headerRow);
  const historyColumns = NAD_HISTORY_COLUMNS.filter((h) => h.revision < stage);
  const descriptionRows = verticallyMergedCCells(sheet);
  const rawLines = [];
  let currentOutcome = null;
  let currentOutput = null;
  let currentActivity = null;

  for (let rowNumber = startRow; rowNumber <= lastRow; rowNumber += 1) {
    const row = sheet.getRow(rowNumber);
    const a = cellText(row.getCell(1)).trim();
    const b = cellText(row.getCell(2)).trim();
    const c = cellText(row.getCell(3)).trim();
    const costType = cellText(row.getCell(NAD_COLUMNS.costType)).trim();

    if (NAD_END_MARKER.test(a)) break;

    if (costType) {
      const rowErrors = [];
      const numberOrZero = (column, label) => {
        const cell = row.getCell(column);
        const text = cellText(cell).trim();
        if (!text) return 0;
        const value = cellNumber(cell);
        if (value === null) {
          rowErrors.push(`${label} must be a number`);
          return 0;
        }
        if (value < 0) rowErrors.push(`${label} can't be negative`);
        return value;
      };
      const unitPrice = numberOrZero(NAD_COLUMNS.unitCost, 'Unit cost');
      const quantity = numberOrZero(NAD_COLUMNS.quantity, 'Quantity');
      const frequency = numberOrZero(NAD_COLUMNS.frequency, 'Frequency');
      // Totals of earlier review stages (blank = no history for that stage).
      const history = historyColumns
        .map(({ revision, column }) => {
          const cell = row.getCell(column);
          if (!cellText(cell).trim()) return null;
          const value = cellNumber(cell);
          if (value === null || value < 0) {
            rowErrors.push(`${revisionLabel(revision)} budget (column ${String.fromCharCode(64 + column)}) must be a number 0 or greater`);
            return null;
          }
          return { revision, totalAmount: value };
        })
        .filter(Boolean);

      if (programType === 'Activity') {
        if (!currentOutcome) rowErrors.push('no Outcome (column A) set above it');
        if (!currentOutput) rowErrors.push('no Output (column B) set above it');
      }
      if (!currentActivity) rowErrors.push('no Activity (column C) set above it');

      if (rowErrors.length) {
        errors.push(`Row ${rowNumber} ("${costType}"): ${rowErrors.join(', ')}.`);
        continue;
      }

      rawLines.push({
        rowNumber,
        outcome: programType === 'Admin' ? 'General' : currentOutcome,
        output: programType === 'Admin' ? 'General' : currentOutput,
        activity: currentActivity,
        costType,
        units: cellText(row.getCell(NAD_COLUMNS.units)).trim(),
        unitPrice,
        quantity,
        frequency,
        history,
      });
      continue;
    }

    if (a) {
      // Outcome row (a section merged across A:C shows the same text in B and C).
      currentOutcome = a;
      currentOutput = null;
      currentActivity = null;
    } else if (b) {
      currentOutput = b;
      currentActivity = null;
    } else if (c && !descriptionRows.has(rowNumber) && !NAD_FILLER_TEXT.test(c)) {
      currentActivity = c;
    }
  }

  // Name lines by cost type; when a cost type repeats within an activity, add the
  // Units text so each line has a unique, stable name for re-upload matching.
  const activityKey = (line) => [line.outcome, line.output, line.activity].map(nameKey).join('|');
  const costTypeCounts = new Map();
  for (const line of rawLines) {
    const key = `${activityKey(line)}|${nameKey(line.costType)}`;
    costTypeCounts.set(key, (costTypeCounts.get(key) || 0) + 1);
  }

  const usedNames = new Set();
  const lines = rawLines.map((line) => {
    const repeated = costTypeCounts.get(`${activityKey(line)}|${nameKey(line.costType)}`) > 1;
    let name = repeated && line.units && nameKey(line.units) !== nameKey(line.costType)
      ? `${line.costType} – ${line.units}`
      : line.costType;
    if (usedNames.has(`${activityKey(line)}|${nameKey(name)}`)) {
      name = `${name} (row ${line.rowNumber})`;
      warnings.push(
        `Row ${line.rowNumber}: "${line.costType}" appears more than once under "${line.activity}" with the same Units text, so it was named "${name}". Give each line a different Units description to keep names stable.`
      );
    }
    usedNames.add(`${activityKey(line)}|${nameKey(name)}`);
    return {
      outcome: line.outcome,
      output: line.output,
      activity: line.activity,
      // Both columns are VARCHAR(255).
      name: name.slice(0, 255),
      units: (line.units || line.costType).slice(0, 255),
      unitPrice: line.unitPrice,
      quantity: line.quantity,
      frequency: line.frequency,
      history: line.history,
    };
  });

  return { errors, lines, warnings, fileProgramName, stage };
};

// ─── Simple template layout (older template) ───────────────────────────────
const parseTemplateSheet = (sheet, programType) => {
  const errors = [];
  const lines = [];
  let currentOutcome = null;
  let currentOutput = null;
  let currentActivity = null;
  const seenLineKeys = new Set();

  const lastRow = Math.max(sheet.actualRowCount || 0, sheet.rowCount || 0);
  for (let rowNumber = BUDGET_TEMPLATE_DATA_START_ROW; rowNumber <= lastRow; rowNumber += 1) {
    const row = sheet.getRow(rowNumber);

    const outcomeText = cellText(row.getCell(1)).trim();
    const outputText = cellText(row.getCell(2)).trim();
    const activityText = cellText(row.getCell(3)).trim();
    const costTypeText = cellText(row.getCell(5)).trim();

    if (outcomeText) currentOutcome = outcomeText;
    if (outputText) currentOutput = outputText;
    if (activityText) currentActivity = activityText;

    if (!costTypeText) continue; // spacer/carry-forward row, not a budget line

    const unitsText = cellText(row.getCell(6)).trim();
    const unitCost = cellNumber(row.getCell(7));
    const quantity = cellNumber(row.getCell(8));
    const frequency = cellNumber(row.getCell(9));

    const rowErrors = [];
    if (programType === 'Activity') {
      if (!currentOutcome) rowErrors.push('no Outcome set above it');
      if (!currentOutput) rowErrors.push('no Output set above it');
    }
    if (!currentActivity) rowErrors.push('no Activity set above it');
    if (!unitsText) rowErrors.push('Units is required');
    if (unitCost === null || unitCost < 0) rowErrors.push('Unit cost must be a number 0 or greater');
    if (quantity === null || quantity <= 0) rowErrors.push('Quantity must be a number greater than 0');
    if (frequency === null || frequency <= 0) rowErrors.push('Frequency must be a number greater than 0');

    // Admin-type programs are always attached under the hidden
    // General/General outcome+output created at program setup time -
    // Outcome/Output columns are meant to stay blank for them.
    const lineOutcome = programType === 'Admin' ? 'General' : currentOutcome;
    const lineOutput = programType === 'Admin' ? 'General' : currentOutput;

    // Budget lines are merged into the existing structure by name, so a name
    // may only appear once per activity or the match would be ambiguous.
    if (currentActivity) {
      const lineKey = [lineOutcome, lineOutput, currentActivity, costTypeText].map(nameKey).join('|');
      if (seenLineKeys.has(lineKey)) {
        rowErrors.push(`duplicate budget line under activity "${currentActivity}"`);
      }
      seenLineKeys.add(lineKey);
    }

    if (rowErrors.length) {
      errors.push(`Row ${rowNumber} ("${costTypeText}"): ${rowErrors.join(', ')}.`);
      continue;
    }

    lines.push({
      outcome: lineOutcome,
      output: lineOutput,
      activity: currentActivity,
      name: costTypeText,
      units: unitsText,
      unitPrice: unitCost,
      quantity,
      frequency,
    });
  }

  return { errors, lines };
};

// Groups the flat, carry-forward-resolved line list back into the nested
// outcome > output > activity > budgetLines tree saveProgramStructure works
// with, assigning sortOrder by first-seen order at each level.
const buildBudgetTree = (lines) => {
  const outcomes = [];
  const outcomeByName = new Map();

  for (const line of lines) {
    let outcome = outcomeByName.get(nameKey(line.outcome));
    if (!outcome) {
      outcome = { name: line.outcome, sortOrder: outcomes.length, outputs: [], outputByName: new Map() };
      outcomeByName.set(nameKey(line.outcome), outcome);
      outcomes.push(outcome);
    }

    let output = outcome.outputByName.get(nameKey(line.output));
    if (!output) {
      output = { name: line.output, sortOrder: outcome.outputs.length, activities: [], activityByName: new Map() };
      outcome.outputByName.set(nameKey(line.output), output);
      outcome.outputs.push(output);
    }

    let activity = output.activityByName.get(nameKey(line.activity));
    if (!activity) {
      activity = { name: line.activity, sortOrder: output.activities.length, budgetLines: [] };
      output.activityByName.set(nameKey(line.activity), activity);
      output.activities.push(activity);
    }

    activity.budgetLines.push({
      name: line.name,
      units: line.units,
      unitPrice: line.unitPrice,
      quantity: line.quantity,
      frequency: line.frequency,
      history: line.history || [],
      sortOrder: activity.budgetLines.length,
    });
  }

  return outcomes;
};

const mapProgramNode = (row) => ({
  id: String(row.id),
  name: row.name,
  quantity: Number(row.quantity || 1),
  frequency: Number(row.frequency || 1),
  unitPrice: Number(row.unit_price || 0),
  units: row.units || null,
  totalAmount: Number(row.total_amount || 0),
  sortOrder: Number(row.sort_order || 0)
});

const buildStructure = async (programIds) => {
  if (!programIds.length) return [];

  const placeholders = programIds.map(() => '?').join(', ');
  const [outcomes] = await db.execute(
    `SELECT id, program_id, name, sort_order
     FROM program_outcomes
     WHERE deleted = 0 AND program_id IN (${placeholders})
     ORDER BY sort_order ASC, created_at ASC`,
    programIds
  );

  const outcomeIds = outcomes.map((row) => String(row.id));
  let outputs = [];
  let activities = [];
  let budgetLines = [];

  if (outcomeIds.length) {
    const outcomePlaceholders = outcomeIds.map(() => '?').join(', ');
    [outputs] = await db.execute(
      `SELECT id, outcome_id, name, sort_order
       FROM program_outputs
       WHERE deleted = 0 AND outcome_id IN (${outcomePlaceholders})
       ORDER BY sort_order ASC, created_at ASC`,
      outcomeIds
    );

    const outputIds = outputs.map((row) => String(row.id));
    if (outputIds.length) {
      const outputPlaceholders = outputIds.map(() => '?').join(', ');
      [activities] = await db.execute(
        `SELECT id, output_id, name, sort_order
         FROM program_activities
         WHERE deleted = 0 AND output_id IN (${outputPlaceholders})
         ORDER BY sort_order ASC, created_at ASC`,
        outputIds
      );

      const activityIds = activities.map((row) => String(row.id));
      if (activityIds.length) {
        const activityPlaceholders = activityIds.map(() => '?').join(', ');
        [budgetLines] = await db.execute(
          `SELECT id, activity_id, name, quantity, frequency, unit_price, units, total_amount, sort_order
           FROM program_budget_lines
           WHERE deleted = 0 AND activity_id IN (${activityPlaceholders})
           ORDER BY sort_order ASC, created_at ASC`,
          activityIds
        );
      }
    }
  }

  // Frozen figures of earlier review stages, per budget line.
  const revisionsByLine = {};
  if (budgetLines.length) {
    const lineIds = budgetLines.map((row) => String(row.id));
    const [revisionRows] = await db.execute(
      `SELECT budget_line_id, revision, quantity, frequency, unit_price, units, total_amount, has_breakdown
       FROM program_budget_line_revisions
       WHERE budget_line_id IN (${lineIds.map(() => '?').join(', ')})
       ORDER BY revision ASC`,
      lineIds
    );
    for (const row of revisionRows) {
      const key = String(row.budget_line_id);
      if (!revisionsByLine[key]) revisionsByLine[key] = [];
      const hasBreakdown = Boolean(row.has_breakdown);
      revisionsByLine[key].push({
        revision: Number(row.revision),
        label: revisionLabel(row.revision),
        quantity: hasBreakdown && row.quantity !== null ? Number(row.quantity) : null,
        frequency: hasBreakdown && row.frequency !== null ? Number(row.frequency) : null,
        unitPrice: hasBreakdown && row.unit_price !== null ? Number(row.unit_price) : null,
        units: row.units || null,
        totalAmount: Number(row.total_amount || 0),
        hasBreakdown
      });
    }
  }

  const budgetLinesByActivity = budgetLines.reduce((acc, row) => {
    const key = String(row.activity_id);
    if (!acc[key]) acc[key] = [];
    acc[key].push({ ...mapProgramNode(row), revisions: revisionsByLine[String(row.id)] || [] });
    return acc;
  }, {});

  const activitiesByOutput = activities.reduce((acc, row) => {
    const key = String(row.output_id);
    if (!acc[key]) acc[key] = [];
    acc[key].push({
      ...mapProgramNode(row),
      budgetLines: budgetLinesByActivity[String(row.id)] || []
    });
    return acc;
  }, {});

  const outputsByOutcome = outputs.reduce((acc, row) => {
    const key = String(row.outcome_id);
    if (!acc[key]) acc[key] = [];
    acc[key].push({
      ...mapProgramNode(row),
      activities: activitiesByOutput[String(row.id)] || []
    });
    return acc;
  }, {});

  return outcomes.reduce((acc, row) => {
    const key = String(row.program_id);
    if (!acc[key]) acc[key] = [];
    acc[key].push({
      ...mapProgramNode(row),
      outputs: outputsByOutcome[String(row.id)] || []
    });
    return acc;
  }, {});
};


export const fetchPrograms = async ({id, programManager_id}) => {
  try {
    let values = [];
    let where = "WHERE p.deleted = 0";
    
    if (id) {
      where += " AND p.id = ?";
      values.push(id);
    }

    if (programManager_id) {
      where += " AND p.program_manager_id = ?";
      values.push(programManager_id);
    }

    const [rows] = await db.execute(
      `SELECT p.id, p.name, p.description, p.budget_amount, p.program_manager_id, p.status, p.type, p.created_at,
              p.current_revision, p.closed_at, p.closure_note, u.name AS program_manager_name,
              cu.name AS closed_by_name
      FROM programs p
      LEFT JOIN users u ON u.id = p.program_manager_id
      LEFT JOIN users cu ON cu.id = p.closed_by
      ${where}
      ORDER BY p.created_at DESC`,
      values
    );

    if (!rows.length) return [];

    const programIds = rows.map((row) => String(row.id));
    const structureByProgram = await buildStructure(programIds);

    const [stageRows] = await db.execute(
      `SELECT r.program_id, r.revision, r.budget_amount, r.started_at, r.note, r.source, u.name AS started_by_name
       FROM program_budget_revisions r
       LEFT JOIN users u ON u.id = r.started_by
       WHERE r.program_id IN (${programIds.map(() => '?').join(', ')})`,
      programIds
    );
    // Amount already accounted for: accountabilities submitted against the program's
    // requisitions (drafts aren't submitted yet, so they don't count).
    const [accountedRows] = await db.execute(
      `SELECT r.program_id, COALESCE(SUM(a.total_accounted_amount), 0) AS accounted
       FROM accountability_records a
       JOIN requisitions r ON r.id = a.requisition_id AND r.deleted = 0
       WHERE a.status <> 'Draft' AND r.program_id IN (${programIds.map(() => '?').join(', ')})
       GROUP BY r.program_id`,
      programIds
    );
    const accountedByProgram = new Map(accountedRows.map((row) => [String(row.program_id), Number(row.accounted || 0)]));

    const stagesByProgram = stageRows.reduce((acc, row) => {
      (acc[String(row.program_id)] ||= {})[Number(row.revision)] = row;
      return acc;
    }, {});

    return rows.map((row) => {
      const outcomes = structureByProgram[String(row.id)] || [];
      const currentRevision = Number(row.current_revision || 0);
      const lines = outcomes.flatMap((oc) => oc.outputs.flatMap((op) => op.activities.flatMap((a) => a.budgetLines)));

      // Latest stage = the live budget lines; earlier stages = their frozen figures.
      const budgetTotal = lines.reduce((sum, line) => sum + line.totalAmount, 0);
      const stages = stagesByProgram[String(row.id)] || {};
      const revisionTotals = Array.from({ length: currentRevision + 1 }, (_, revision) => ({
        revision,
        label: revisionLabel(revision),
        isCurrent: revision === currentRevision,
        totalAmount: revision === currentRevision
          ? budgetTotal
          : lines.reduce(
            (sum, line) => sum + (line.revisions.find((r) => r.revision === revision)?.totalAmount || 0),
            0
          ),
        // How many lines have figures for this stage (0 = stage never recorded per line).
        recordedLines: revision === currentRevision
          ? lines.length
          : lines.filter((line) => line.revisions.some((r) => r.revision === revision)).length,
        // Program budget amount in that stage (the current stage = the program's amount now).
        budgetAmount: revision === currentRevision
          ? Number(row.budget_amount || 0)
          : (stages[revision]?.budget_amount !== null && stages[revision]?.budget_amount !== undefined
            ? Number(stages[revision].budget_amount)
            : null),
        startedAt: stages[revision]?.started_at || (revision === 0 ? row.created_at : null),
        startedByName: stages[revision]?.started_by_name || null,
        note: stages[revision]?.note || null,
        source: stages[revision]?.source || null
      }));

      return {
        id: String(row.id),
        name: row.name,
        description: row.description || '',
        budgetAmount: Number(row.budget_amount || 0),
        budgetTotal,
        accountedTotal: accountedByProgram.get(String(row.id)) || 0,
        currentRevision,
        currentRevisionLabel: revisionLabel(currentRevision),
        revisionTotals,
        programManagerId: row.program_manager_id || null,
        programManagerName: row.program_manager_name || null,
        status: row.status,
        closedAt: row.closed_at ? new Date(row.closed_at).toISOString() : null,
        closedByName: row.closed_by_name || null,
        closureNote: row.closure_note || null,
        type: row.type || 'Activity',
        createdAt: row.created_at,
        outcomes
      };
    });
  } catch (error) {
    throw new GraphQLError(error.message || 'Failed to fetch programs.');
  }
};

const fetchProgramManagers = async () => {
  const [rows] = await db.execute(
    `SELECT u.id, u.name, r.name AS role_name
     FROM users u
     LEFT JOIN roles r ON r.id = u.role_id
     WHERE u.deleted = 0
     AND r.name IN ('Program Staff')
     ORDER BY u.name ASC`
  );

  return rows.map((row) => ({
    id: String(row.id),
    name: row.name,
    role: row.role_name || 'Staff'
  }));
};

const programsResolvers = {
  JSON: JSONResolver,
  Query: {
    programs: async (_parent, args, context) => {
      const { limit, offset, search } = args;
      const userPermissions = context.req.user.permissions;
      const user_id = context.req.user.id;

      checkPermission(
        userPermissions,
        "can_view_programs", 
        "You dont have permissions to view programs"
      );

      const canViewOwnPrograms = hasPermission(
        userPermissions,
        "can_view_own_programs"
      );

      // console.log(canViewOwnPrograms, user_id)

      const canManageAllPrograms = hasPermission(
        userPermissions,
        "can_manage_programs"
      );

      return await fetchPrograms({
        id: null,
        programManager_id : canViewOwnPrograms? user_id: null
      })
    },
    programManagers: async () => fetchProgramManagers(),

    programClosureCheck: async (_parent, { programId }, context) => {
      const userPermissions = context?.req?.user?.permissions;
      if (!hasPermission(userPermissions, 'can_close_program') && !hasPermission(userPermissions, 'can_manage_programs')) {
        throw new GraphQLError("You don't have permission to close programs.", { extensions: { code: 'FORBIDDEN' } });
      }
      return getProgramClosureCheck(String(programId || '').trim());
    }
  },
  Mutation: {
    createProgram: async (_parent, { input }, context) => {
      const userId = context?.req?.user?.id || null;
      const saveId = input?.id || null;

      const requestedType = input?.type || 'Activity';
      if (!['Activity', 'Admin'].includes(requestedType)) {
        throw new GraphQLError('Invalid program type.', { extensions: { code: 'BAD_USER_INPUT' } });
      }

      const data = {
        name: String(input?.name || '').trim(),
        description: input?.description ? String(input.description).trim() : null,
        budget_amount: Number(input?.budgetAmount || 0),
        program_manager_id: input?.programManagerId || null,
        deleted: 0,
        updated_by: userId,
        updated_at: new Date()
      };

      // type, created_by and created_at are only set at creation time, so an
      // edit never overwrites them.
      // Status is 'active' on creation and only changes through closeProgram.
      if (saveId) {
        await assertProgramOpen(saveId);
      } else {
        data.status = 'active';
      }

      if (!saveId) {
        data.type = requestedType;
        data.created_by = userId;
        data.created_at = new Date();
      }

      if (!data.name) {
        throw new GraphQLError('Program name is required.', { extensions: { code: 'BAD_USER_INPUT' } });
      }

      let connection;
      let previous = null;
      let savedId;

      try {
        const [[existing]] = await db.execute(
          `SELECT id FROM programs WHERE deleted = 0 AND LOWER(name) = LOWER(?) LIMIT 1`,
          [data.name]
        );

        if (existing && String(existing.id) !== String(saveId || '')) {
          throw new GraphQLError('A program with this name already exists.', {
            extensions: { code: 'BAD_USER_INPUT' }
          });
        }

        if (saveId) {
          [[previous]] = await db.execute(
            `SELECT id, program_manager_id FROM programs WHERE id = ? AND deleted = 0 LIMIT 1`,
            [saveId]
          );
          if (!previous) {
            throw new GraphQLError('Program not found.', { extensions: { code: 'NOT_FOUND' } });
          }
        }

        // The program and (for Admin programs) its General outcome/output are saved
        // together, so a failure never leaves a half-created program behind.
        connection = await db.getConnection();
        await connection.beginTransaction();

        savedId = await saveData({ table: 'programs', id: saveId, data, connection });

        if (!saveId && requestedType === 'Admin') {
          const outcomeId = await saveData({
            table: 'program_outcomes',
            id: null,
            data: { program_id: savedId, name: 'General', sort_order: 0, deleted: 0 },
            connection
          });

          await saveData({
            table: 'program_outputs',
            id: null,
            data: { outcome_id: outcomeId, name: 'General', sort_order: 0, deleted: 0 },
            connection
          });
        }

        await connection.commit();
      } catch (error) {
        if (connection) await connection.rollback().catch(() => undefined);
        if (error instanceof GraphQLError) throw error;
        console.error('createProgram error:', error);
        throw new GraphQLError(saveId ? 'Failed to update the program.' : 'Failed to create the program.', {
          extensions: { code: 'INTERNAL_SERVER_ERROR' }
        });
      } finally {
        if (connection) connection.release();
      }

      const [programs] = await db.execute(
        `SELECT p.id, p.name, p.description, p.budget_amount, p.program_manager_id, p.status, p.type, p.created_at,
                u.name AS program_manager_name
         FROM programs p
         LEFT JOIN users u ON u.id = p.program_manager_id
         WHERE p.id = ?
         LIMIT 1`,
        [savedId]
      );
      const program = programs[0];

      // Tell the program's assigned staff member (in-app + email). Skipped when they
      // made the change themselves. notifyUser never throws, so this can't fail the save.
      const managerId = program?.program_manager_id || null;
      const managerChanged = !saveId || String(previous?.program_manager_id || '') !== String(managerId || '');
      if (managerId && String(managerId) !== String(userId || '')) {
        const isAssignment = managerChanged;
        const title = isAssignment ? 'You have been assigned a program' : 'A program you manage was updated';
        const message = isAssignment
          ? `You have been assigned to manage the program "${program.name}".`
          : `The program "${program.name}" was updated.`;
        const clientUrl = String(process.env.CLIENT_URL || context?.req?.headers?.origin || '').replace(/\/+$/, '');

        notifyUser({
          userId: managerId,
          type: isAssignment ? 'ProgramAssigned' : 'ProgramUpdated',
          title,
          message,
          entityType: 'Program',
          entityId: savedId,
          createdBy: userId,
          email: {
            subject: `${title}: ${program.name}`,
            template: {
              heading: title,
              preheader: message,
              paragraphs: [
                message,
                isAssignment
                  ? 'You can now view its budget and the requisitions raised against it.'
                  : 'Open the program to review the latest details.'
              ],
              details: [
                { label: 'Program', value: program.name },
                { label: 'Type', value: program.type === 'Admin' ? 'Administrative' : 'Activity' },
                { label: 'Budget', value: `UGX ${Number(program.budget_amount || 0).toLocaleString('en-US')}` },
                { label: 'Status', value: program.status }
              ],
              ...(clientUrl ? { action: { label: 'Open program', url: `${clientUrl}/projects` } } : {})
            }
          }
        });
      }

      return {
        success: true,
        message: saveId ? 'Program updated successfully.' : 'Program created successfully.',
        program: {
          id: String(program.id),
          name: program.name,
          description: program.description || '',
          budgetAmount: Number(program.budget_amount || 0),
          programManagerId: program.program_manager_id || null,
          programManagerName: program.program_manager_name || null,
          status: program.status,
          type: program.type || 'Activity',
          createdAt: program.created_at,
          outcomes: []
        }
      };
    },
    saveProgramStructure: async (_parent, { input }, _context) => {
      const programId = String(input?.programId || '').trim();
      if (!programId) {
        throw new GraphQLError('Program is required.', { extensions: { code: 'BAD_USER_INPUT' } });
      }
      

      const [[program]] = await db.execute(`SELECT id FROM programs WHERE id = ? AND deleted = 0 LIMIT 1`, [programId]);
      if (!program) {
        throw new GraphQLError('Program not found.', { extensions: { code: 'NOT_FOUND' } });
      }
      await assertProgramOpen(programId);

      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();
        for (const row of input?.outcomes || []) {
          const data = {
            id: row?.id ? String(row.id) : null,
            program_id: programId,
            name: String(row?.name || '').trim(),
            sort_order: Number.isFinite(Number(row?.sortOrder)) ? Number(row.sortOrder) : 0,
            deleted: 0,
            created_at: new Date(),
            updated_at: new Date()
          };

          const outcomeId = await saveData({
            connection,
            table: 'program_outcomes',
            id: row?.id ? String(row.id) : null,
            data: data
          });

          for (const output of row?.outputs || []) {
            // const outcomeId = outcomeId;
            const outputData = {
              id: output?.id ? String(output.id) : null,
              outcome_id: outcomeId,
              name: String(output?.name || '').trim(),
              sort_order: Number.isFinite(Number(output?.sortOrder)) ? Number(output.sortOrder) : 0,
              deleted: 0
            };
            // const outputs = Array.isArray(row?.outputs) ? row.outputs : [];
            const outputId = await saveData({
              connection,
              table: 'program_outputs',
              id: output?.id ? String(output.id) : null,
              data: outputData
            });

            // console.log('outputId', outputId)

            for (const activities of output?.activities || []) {
              const activityData = {
                id: activities?.id ? String(activities.id) : null,
                output_id: outputId,
                name: String(activities?.name || '').trim(),
                sort_order: Number.isFinite(Number(activities?.sortOrder)) ? Number(activities.sortOrder) : 0,
                deleted: 0
              }

              const activityId = await saveData({
                connection,
                table: 'program_activities',
                id: activities?.id ? String(activities.id) : null,
                data: activityData,
              });
              // console.log('activityId', activityId)

              for (const budgetLine of activities?.budgetLines || []) {
                const budgetLineData = {
                  id: budgetLine?.id ? String(budgetLine.id) : null,
                  activity_id: activityId,
                  name: String(budgetLine?.name || '').trim(),
                  sort_order: Number.isFinite(Number(budgetLine?.sortOrder)) ? Number(budgetLine.sortOrder) : 0,
                  quantity: Number.isFinite(Number(budgetLine?.quantity)) ? Number(budgetLine.quantity) : 1,
                  frequency: Number.isFinite(Number(budgetLine?.frequency)) ? Number(budgetLine.frequency) : 1,
                  unit_price: Number.isFinite(Number(budgetLine?.unitPrice)) ? Number(budgetLine.unitPrice) : 0,
                  units: String(budgetLine?.units || '').trim(),
                  total_amount: Number.isFinite(Number(budgetLine?.totalAmount))
                    ? Number(budgetLine.totalAmount)
                    : (Number.isFinite(Number(budgetLine?.quantity)) ? Number(budgetLine.quantity) : 1) *
                      (Number.isFinite(Number(budgetLine?.frequency)) ? Number(budgetLine.frequency) : 1) *
                      (Number.isFinite(Number(budgetLine?.unitPrice)) ? Number(budgetLine.unitPrice) : 0),

                }

                await saveData({
                  connection,
                  table: 'program_budget_lines',
                  id: budgetLine?.id ? String(budgetLine.id) : null,
                  data: budgetLineData
                });
              }
            }
          }
        }
        await connection.commit();
        return { success: true, message: 'Program structure saved successfully.' };
      } catch (error) {
        await connection.rollback();
        throw error;
      } finally {
        connection.release();
      }
    },
    uploadProgramBudget: async (_parent, { programId, file, dryRun = false }, context) => {
      const userPermissions = context?.req?.user?.permissions;
      checkPermission(
        userPermissions,
        'can_manage_programs',
        "You don't have permission to upload a program's budget."
      );

      const id = String(programId || '').trim();
      if (!id) {
        throw new GraphQLError('Program is required.', { extensions: { code: 'BAD_USER_INPUT' } });
      }

      const [[program]] = await db.execute(
        `SELECT id, name, type, budget_amount, current_revision FROM programs WHERE id = ? AND deleted = 0 LIMIT 1`,
        [id]
      );
      if (!program) {
        throw new GraphQLError('Program not found.', { extensions: { code: 'NOT_FOUND' } });
      }
      const programType = program.type || 'Activity';
      await assertProgramOpen(id);

      const uploaded = await saveUpload({
        file,
        subdir: 'budget_uploads',
        verifySignature: true,
        maxSize: 5 * 1024 * 1024,
      });
      const absolutePath = path.join(__dirname, '../../public', uploaded.path);

      if (!/\.xlsx$/i.test(uploaded.originalName || '')) {
        fs.unlink(absolutePath, () => {});
        throw new GraphQLError('Please upload an .xlsx file.', { extensions: { code: 'BAD_USER_INPUT' } });
      }

      let parsed;
      try {
        parsed = await parseBudgetWorkbook(absolutePath, programType);
      } catch (error) {
        throw new GraphQLError(`Could not read the uploaded file: ${error.message}`);
      } finally {
        fs.unlink(absolutePath, () => {});
      }

      const warnings = [...(parsed.warnings || [])];
      if (parsed.fileProgramName && nameKey(parsed.fileProgramName) !== nameKey(program.name)) {
        warnings.unshift(
          `This file is labelled "${parsed.fileProgramName}" but you're uploading it to "${program.name}". Check it's the right budget before saving.`
        );
      }

      if (parsed.errors.length) {
        return {
          success: false,
          message: 'The file has errors and nothing was saved. Fix these and re-upload.',
          createdBudgetLines: 0,
          errors: parsed.errors,
          warnings,
        };
      }

      if (!parsed.lines.length) {
        return {
          success: false,
          message: 'No budget lines were found in the file.',
          createdBudgetLines: 0,
          errors: [],
          warnings,
        };
      }

      // Review stages: the file's figures belong to stage fileStage (NAD's workbook
      // says e.g. "BUDGET REVISION II"; the older template has no stage, so it
      // updates the program's current stage).
      const programStage = Number(program.current_revision || 0);
      const fileStage = Number.isInteger(parsed.stage) ? parsed.stage : programStage;
      if (fileStage < programStage) {
        return {
          success: false,
          message: `This file is a ${revisionLabel(fileStage)} budget, but the program is already at ${revisionLabel(programStage)}. Upload the ${revisionLabel(programStage)} figures instead.`,
          createdBudgetLines: 0,
          errors: [],
          warnings,
        };
      }
      const revisionChange = fileStage > programStage
        ? { from: programStage, fromLabel: revisionLabel(programStage), to: fileStage, toLabel: revisionLabel(fileStage) }
        : null;

      const tree = buildBudgetTree(parsed.lines);

      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();

        // Moving to a later review: keep the program's current figures as the stage
        // it is leaving, then the file's figures become the new current stage.
        if (revisionChange) {
          await freezeStage(connection, id, programStage);
          await freezeProgramBudget(connection, id, programStage);
          await connection.execute(
            `UPDATE programs SET current_revision = ?, updated_by = ?, updated_at = NOW() WHERE id = ?`,
            [fileStage, context?.req?.user?.id || null, id]
          );
          // The workbook carries line figures, not the program budget amount, so the
          // program budget carries over; it can be changed on the program afterwards.
          for (let stage = programStage + 1; stage <= fileStage; stage += 1) {
            await recordStage(connection, {
              programId: id,
              revision: stage,
              userId: context?.req?.user?.id || null,
              budgetAmount: Number(program.budget_amount || 0),
              note: 'Budget workbook upload',
              source: 'upload',
            });
          }
        }

        // Earlier-stage totals from the file (Original / Revision I columns) are
        // stored as history only where the line has none yet - figures recorded in
        // the system are never overwritten by the file.
        let historyValuesImported = 0;
        const saveHistory = async (budgetLineId, line) => {
          for (const entry of line.history || []) {
            if (entry.revision >= fileStage) continue;
            const [result] = await connection.execute(
              `INSERT IGNORE INTO program_budget_line_revisions
                 (budget_line_id, revision, quantity, frequency, unit_price, units, total_amount, has_breakdown, created_at)
               VALUES (?, ?, NULL, NULL, NULL, ?, ?, 0, NOW())`,
              [budgetLineId, entry.revision, line.units, entry.totalAmount]
            );
            historyValuesImported += result.affectedRows;
          }
        };

        // Merge the upload into the existing structure by name rather than
        // replacing it: requisitions reference these rows by id, so existing
        // outcomes/outputs/activities/budget lines are reused (and budget
        // line values updated where they changed). Nothing is deleted - rows
        // missing from the file are left as they are.
        //
        // With dryRun the exact same work runs inside the transaction and is
        // then rolled back, so the preview always matches what Save applies.
        const loadChildren = async (table, parentColumn, parentId, columns = 'id, name, sort_order') => {
          const [rows] = await connection.execute(
            `SELECT ${columns} FROM ${table}
             WHERE ${parentColumn} = ? AND deleted = 0
             ORDER BY sort_order ASC, created_at ASC`,
            [parentId]
          );
          const byName = new Map();
          for (const row of rows) {
            const key = nameKey(row.name);
            if (!byName.has(key)) byName.set(key, row);
          }
          return byName;
        };

        const changes = [];

        const upsertNode = async ({ table, level, path, parentColumn, parentId, existing, name, sortOrder }) => {
          const match = existing.get(nameKey(name));
          if (match) {
            if (Number(match.sort_order) !== sortOrder) {
              await connection.execute(`UPDATE ${table} SET sort_order = ? WHERE id = ?`, [sortOrder, match.id]);
            }
            return match.id;
          }
          const newId = await saveData({
            connection,
            table,
            id: null,
            data: { [parentColumn]: parentId, name, sort_order: sortOrder, deleted: 0 },
          });
          existing.set(nameKey(name), { id: newId, name, sort_order: sortOrder });
          changes.push({ level, action: 'new', path, name });
          return newId;
        };

        let createdBudgetLines = 0;
        let updatedBudgetLines = 0;
        let unchangedBudgetLines = 0;

        const existingOutcomes = await loadChildren('program_outcomes', 'program_id', id);
        for (const outcome of tree) {
          const outcomeId = await upsertNode({
            table: 'program_outcomes',
            level: 'outcome',
            path: null,
            parentColumn: 'program_id',
            parentId: id,
            existing: existingOutcomes,
            name: outcome.name,
            sortOrder: outcome.sortOrder,
          });

          const existingOutputs = await loadChildren('program_outputs', 'outcome_id', outcomeId);
          for (const output of outcome.outputs) {
            const outputId = await upsertNode({
              table: 'program_outputs',
              level: 'output',
              path: outcome.name,
              parentColumn: 'outcome_id',
              parentId: outcomeId,
              existing: existingOutputs,
              name: output.name,
              sortOrder: output.sortOrder,
            });

            const existingActivities = await loadChildren('program_activities', 'output_id', outputId);
            for (const activity of output.activities) {
              const activityId = await upsertNode({
                table: 'program_activities',
                level: 'activity',
                path: `${outcome.name} › ${output.name}`,
                parentColumn: 'output_id',
                parentId: outputId,
                existing: existingActivities,
                name: activity.name,
                sortOrder: activity.sortOrder,
              });

              const linePath = `${outcome.name} › ${output.name} › ${activity.name}`;
              const existingLines = await loadChildren(
                'program_budget_lines',
                'activity_id',
                activityId,
                'id, name, quantity, frequency, unit_price, units, total_amount, sort_order'
              );
              for (const line of activity.budgetLines) {
                const totalAmount = line.quantity * line.frequency * line.unitPrice;
                const match = existingLines.get(nameKey(line.name));
                const lineChange = {
                  level: 'budgetLine',
                  path: linePath,
                  name: line.name,
                  units: line.units,
                  unitPrice: line.unitPrice,
                  quantity: line.quantity,
                  frequency: line.frequency,
                  totalAmount,
                };

                if (!match) {
                  const newLineId = await saveData({
                    connection,
                    table: 'program_budget_lines',
                    id: null,
                    data: {
                      activity_id: activityId,
                      name: line.name,
                      quantity: line.quantity,
                      frequency: line.frequency,
                      unit_price: line.unitPrice,
                      units: line.units,
                      total_amount: totalAmount,
                      sort_order: line.sortOrder,
                      deleted: 0,
                    },
                  });
                  createdBudgetLines += 1;
                  changes.push({ ...lineChange, action: 'new' });
                  await saveHistory(newLineId, line);
                  continue;
                }

                await saveHistory(match.id, line);

                const previousUnits = String(match.units ?? '').trim();
                const valuesChanged =
                  previousUnits !== line.units ||
                  !sameNumber(match.unit_price, line.unitPrice) ||
                  !sameNumber(match.quantity, line.quantity) ||
                  !sameNumber(match.frequency, line.frequency) ||
                  !sameNumber(match.total_amount, totalAmount);

                if (valuesChanged) {
                  await connection.execute(
                    `UPDATE program_budget_lines
                     SET quantity = ?, frequency = ?, unit_price = ?, units = ?, total_amount = ?, sort_order = ?
                     WHERE id = ?`,
                    [line.quantity, line.frequency, line.unitPrice, line.units, totalAmount, line.sortOrder, match.id]
                  );
                  updatedBudgetLines += 1;
                  changes.push({
                    ...lineChange,
                    action: 'updated',
                    previousUnits,
                    previousUnitPrice: Number(match.unit_price || 0),
                    previousQuantity: Number(match.quantity || 0),
                    previousFrequency: Number(match.frequency || 0),
                    previousTotalAmount: Number(match.total_amount || 0),
                  });
                } else {
                  if (Number(match.sort_order) !== line.sortOrder) {
                    await connection.execute(
                      `UPDATE program_budget_lines SET sort_order = ? WHERE id = ?`,
                      [line.sortOrder, match.id]
                    );
                  }
                  unchangedBudgetLines += 1;
                  changes.push({ ...lineChange, action: 'unchanged' });
                }
              }
            }
          }
        }

        const plural = (count) => (count === 1 ? '' : 's');
        const summary = `${createdBudgetLines} new, ${updatedBudgetLines} updated, ${unchangedBudgetLines} unchanged budget line${plural(createdBudgetLines + updatedBudgetLines + unchangedBudgetLines)}${revisionChange ? `; moves the budget to ${revisionChange.toLabel}` : ''}`;

        if (dryRun) {
          await connection.rollback();
        } else {
          await connection.commit();
        }

        return {
          success: true,
          dryRun: Boolean(dryRun),
          message: dryRun ? `Preview - ${summary}.` : `Budget saved - ${summary}.`,
          createdBudgetLines,
          updatedBudgetLines,
          unchangedBudgetLines,
          changes,
          errors: [],
          warnings,
          revisionChange,
          historyValuesImported,
        };
      } catch (error) {
        await connection.rollback();
        throw new GraphQLError(error.message || 'Failed to upload budget.');
      } finally {
        connection.release();
      }
    },
    createProgramBudgetLine: async (_parent, { input }, context) => {
      const userPermissions = context?.req?.user?.permissions;
      checkPermission(
        userPermissions,
        'can_add_budget_lines',
        "You don't have permission to add a new budget line."
      );

      const activityId = String(input?.activityId || '').trim();
      const name = String(input?.name || '').trim();
      const units = String(input?.units || '').trim();

      if (!activityId) {
        throw new GraphQLError('Activity is required.', { extensions: { code: 'BAD_USER_INPUT' } });
      }
      if (!name) {
        throw new GraphQLError('Budget line name is required.', { extensions: { code: 'BAD_USER_INPUT' } });
      }
      if (!units) {
        throw new GraphQLError('Units is required.', { extensions: { code: 'BAD_USER_INPUT' } });
      }
      await assertProgramOpen(activityId, { byActivity: true });

      const [[activity]] = await db.execute(
        `SELECT id FROM program_activities WHERE id = ? AND deleted = 0 LIMIT 1`,
        [activityId]
      );
      if (!activity) {
        throw new GraphQLError('Activity not found.', { extensions: { code: 'NOT_FOUND' } });
      }

      const [[existing]] = await db.execute(
        `SELECT id FROM program_budget_lines WHERE activity_id = ? AND deleted = 0 AND LOWER(name) = LOWER(?) LIMIT 1`,
        [activityId, name]
      );
      if (existing) {
        throw new GraphQLError('A budget line with this name already exists under this activity.', {
          extensions: { code: 'BAD_USER_INPUT' }
        });
      }

      const [[{ nextSortOrder }]] = await db.execute(
        `SELECT COUNT(*) AS nextSortOrder FROM program_budget_lines WHERE activity_id = ? AND deleted = 0`,
        [activityId]
      );

      const quantity = Number.isFinite(Number(input?.quantity)) && Number(input.quantity) > 0 ? Number(input.quantity) : 1;
      const frequency = Number.isFinite(Number(input?.frequency)) && Number(input.frequency) > 0 ? Number(input.frequency) : 1;
      const unitPrice = Number.isFinite(Number(input?.unitPrice)) ? Number(input.unitPrice) : 0;

      const budgetLineId = await saveData({
        table: 'program_budget_lines',
        id: null,
        data: {
          activity_id: activityId,
          name,
          quantity,
          frequency,
          unit_price: unitPrice,
          units,
          total_amount: quantity * frequency * unitPrice,
          sort_order: nextSortOrder,
          deleted: 0,
        },
        connection: null,
      });

      const [[row]] = await db.execute(
        `SELECT id, activity_id, name, quantity, frequency, unit_price, units, total_amount, sort_order
         FROM program_budget_lines WHERE id = ? LIMIT 1`,
        [budgetLineId]
      );

      return {
        success: true,
        message: 'Budget line added successfully.',
        budgetLine: mapProgramNode(row),
      };
    },
    deleteProgram: async (_parent, { id }, context) => {
      const userPermissions = context?.req?.user?.permissions;
      checkPermission(
        userPermissions,
        'can_manage_programs',
        "You don't have permission to delete programs."
      );

      const programId = String(id || '').trim();
      if (!programId) {
        throw new GraphQLError('Program is required.', { extensions: { code: 'BAD_USER_INPUT' } });
      }

      const [[program]] = await db.execute(
        `SELECT id FROM programs WHERE id = ? AND deleted = 0 LIMIT 1`,
        [programId]
      );
      if (!program) {
        throw new GraphQLError('Program not found.', { extensions: { code: 'NOT_FOUND' } });
      }

      await saveData({
        table: 'programs',
        id: programId,
        data: {
          deleted: 1,
          updated_by: context?.req?.user?.id || null,
          updated_at: new Date()
        }
      });

      return {
        success: true,
        message: 'Program deleted successfully.',
        program: null
      };
    },

    startBudgetRevision: async (_parent, { programId, note, budgetAmount }, context) => {
      const userId = context?.req?.user?.id || null;
      const userPermissions = context?.req?.user?.permissions;
      if (!hasPermission(userPermissions, 'can_manage_programs') && !hasPermission(userPermissions, 'can_enter_budget')) {
        throw new GraphQLError("You don't have permission to start a budget review.", {
          extensions: { code: 'FORBIDDEN' }
        });
      }

      const id = String(programId || '').trim();
      const trimmedNote = String(note || '').trim().slice(0, 500) || null;
      const newBudgetAmount = Number(budgetAmount);
      if (budgetAmount === null || budgetAmount === undefined || !Number.isFinite(newBudgetAmount) || newBudgetAmount < 0) {
        throw new GraphQLError('Enter the reviewed program budget (0 or more).', { extensions: { code: 'BAD_USER_INPUT' } });
      }
      let connection;
      let next;
      let programName;

      try {
        connection = await db.getConnection();
        await connection.beginTransaction();

        const [[program]] = await connection.execute(
          `SELECT id, name, budget_amount, current_revision, program_manager_id FROM programs WHERE id = ? AND deleted = 0 LIMIT 1 FOR UPDATE`,
          [id]
        );
        if (!program) {
          throw new GraphQLError('Program not found.', { extensions: { code: 'NOT_FOUND' } });
        }
        await assertProgramOpen(id, { executor: connection });

        const current = Number(program.current_revision || 0);
        if (current >= MAX_REVISION) {
          throw new GraphQLError(`${revisionLabel(MAX_REVISION)} is the final budget review for this program.`, {
            extensions: { code: 'BAD_USER_INPUT' }
          });
        }
        next = current + 1;
        programName = program.name;

        // Keep the figures of the stage being left; the live lines become the new stage.
        // The program budget is reviewed too: keep the old amount with the old stage.
        await freezeStage(connection, id, current);
        await freezeProgramBudget(connection, id, current);
        await connection.execute(
          `UPDATE programs SET current_revision = ?, budget_amount = ?, updated_by = ?, updated_at = NOW() WHERE id = ?`,
          [next, newBudgetAmount, userId, id]
        );
        await recordStage(connection, {
          programId: id,
          revision: next,
          userId,
          budgetAmount: newBudgetAmount,
          note: trimmedNote,
          source: 'manual'
        });
        await connection.commit();

        if (program.program_manager_id && String(program.program_manager_id) !== String(userId || '')) {
          const title = `${revisionLabel(next)} started`;
          const message = `${revisionLabel(next)} of the "${program.name}" budget has started. The ${revisionLabel(current)} figures have been kept for reference.`;
          notifyUser({
            userId: program.program_manager_id,
            type: 'BudgetRevisionStarted',
            title,
            message,
            entityType: 'Program',
            entityId: id,
            createdBy: userId,
            email: {
              subject: `${title}: ${program.name}`,
              template: {
                heading: title,
                preheader: message,
                paragraphs: [message, 'Budget lines can now be updated with the revised figures.'],
                details: [
                  { label: 'Program', value: program.name },
                  { label: 'Previous stage', value: revisionLabel(current) },
                  { label: 'New stage', value: revisionLabel(next) },
                  { label: `${revisionLabel(current)} program budget`, value: `UGX ${Number(program.budget_amount || 0).toLocaleString('en-US')}` },
                  { label: `${revisionLabel(next)} program budget`, value: `UGX ${newBudgetAmount.toLocaleString('en-US')}` },
                  ...(trimmedNote ? [{ label: 'Note', value: trimmedNote }] : [])
                ]
              }
            }
          });
        }
      } catch (error) {
        if (connection) await connection.rollback().catch(() => undefined);
        if (error instanceof GraphQLError) throw error;
        console.error('startBudgetRevision error:', error);
        throw new GraphQLError('Failed to start the budget review.', { extensions: { code: 'INTERNAL_SERVER_ERROR' } });
      } finally {
        if (connection) connection.release();
      }

      const [program] = await fetchPrograms({ id });
      return {
        success: true,
        message: `${revisionLabel(next)} started for "${programName}". The previous figures have been kept.`,
        program
      };
    },

    closeProgram: async (_parent, { programId, note }, context) => {
      const userId = context?.req?.user?.id || null;
      checkPermission(
        context?.req?.user?.permissions,
        'can_close_program',
        "You don't have permission to close programs."
      );

      const id = String(programId || '').trim();
      if (!id) {
        throw new GraphQLError('Program is required.', { extensions: { code: 'BAD_USER_INPUT' } });
      }
      const closureNote = String(note || '').trim().slice(0, 500) || null;

      let connection;
      let check;
      let programRow;
      try {
        connection = await db.getConnection();
        await connection.beginTransaction();

        // Lock the program so two people can't close it at once, then re-check its
        // requisitions inside the same transaction.
        [[programRow]] = await connection.execute(
          `SELECT id, name, status, program_manager_id, budget_amount FROM programs
           WHERE id = ? AND deleted = 0 LIMIT 1 FOR UPDATE`,
          [id]
        );
        if (!programRow) {
          throw new GraphQLError('Program not found.', { extensions: { code: 'NOT_FOUND' } });
        }
        if (programRow.status === 'closed') {
          throw new GraphQLError(`"${programRow.name}" is already closed.`, { extensions: { code: 'BAD_USER_INPUT' } });
        }

        check = await getProgramClosureCheck(id, connection);
        if (check.blockers.length) {
          const count = check.blockers.length;
          throw new GraphQLError(
            `"${programRow.name}" can't be closed yet: ${count} requisition${count === 1 ? ' is' : 's are'} still open. ` +
              'Every requisition needs its accountability submitted and closed (or must have been rejected).',
            {
              extensions: {
                code: 'PROGRAM_HAS_OPEN_REQUISITIONS',
                openRequisitions: check.blockers.map((b) => ({
                  requisitionNo: b.requisitionNo,
                  title: b.title,
                  reason: b.reason
                }))
              }
            }
          );
        }

        await connection.execute(
          `UPDATE programs
           SET status = 'closed', closed_at = NOW(), closed_by = ?, closure_note = ?, updated_by = ?, updated_at = NOW()
           WHERE id = ?`,
          [userId, closureNote, userId, id]
        );
        await connection.commit();
      } catch (error) {
        if (connection) await connection.rollback().catch(() => undefined);
        if (error instanceof GraphQLError) throw error;
        console.error('closeProgram error:', error);
        throw new GraphQLError('Failed to close the program.', { extensions: { code: 'INTERNAL_SERVER_ERROR' } });
      } finally {
        if (connection) connection.release();
      }

      const [program] = await fetchPrograms({ id });

      // Tell the program manager (in-app + email), unless they closed it themselves.
      if (programRow.program_manager_id && String(programRow.program_manager_id) !== String(userId || '')) {
        const title = 'Program closed';
        const message = `The program "${programRow.name}" has been closed for the year. No new requisitions or budget changes can be made on it.`;
        notifyUser({
          userId: programRow.program_manager_id,
          type: 'ProgramClosed',
          title,
          message,
          entityType: 'Program',
          entityId: id,
          createdBy: userId,
          email: {
            subject: `${title}: ${programRow.name}`,
            template: {
              heading: title,
              preheader: message,
              paragraphs: [message],
              details: [
                { label: 'Program', value: programRow.name },
                { label: 'Program budget', value: `UGX ${Number(program?.budgetAmount ?? programRow.budget_amount ?? 0).toLocaleString('en-US')}` },
                { label: 'Accounted for', value: `UGX ${Number(program?.accountedTotal || 0).toLocaleString('en-US')}` },
                { label: 'Requisitions', value: `${check.closedRequisitions} closed, ${check.rejectedRequisitions} rejected` },
                { label: 'Closed by', value: program?.closedByName || '—' },
                ...(closureNote ? [{ label: 'Note', value: closureNote }] : [])
              ]
            }
          }
        });
      }

      return {
        success: true,
        message: `"${programRow.name}" has been closed.`,
        program
      };
    }
  }
};

export default programsResolvers;
// Exported for scripts/tests (scripts/buildBudgetTemplate.js verifies its output with it).
export { parseBudgetWorkbook, buildBudgetTree };
