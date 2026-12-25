/**
 * institution-config.js — Institution registry and timetable parser adapter boundary.
 * Keeps university-specific spreadsheet parsing isolated from the universal schedule model
 * (schedule-utils.js) and manual timetable builder.
 */

export const DEFAULT_INSTITUTION_ID = 'lpu';

export const INSTITUTIONS = {
  lpu: {
    id: 'lpu',
    name: 'Lovely Professional University (LPU)',
    shortName: 'LPU',
    defaultTimezone: 'Asia/Kolkata',
    supportedImportFormats: ['.xlsx', '.xls'],
    importLabel: 'LPU UMS Timetable (.xlsx / .xls)',
    supportsExcelImport: true
  },
  other: {
    id: 'other',
    name: 'Other University / Custom Schedule',
    shortName: 'Custom',
    defaultTimezone: 'UTC',
    supportedImportFormats: [],
    importLabel: 'Manual Timetable Builder (university-specific parsers coming soon)',
    supportsExcelImport: false
  }
};

export function listInstitutions() {
  return Object.values(INSTITUTIONS);
}

export function getInstitutionConfig(institutionId) {
  const key = String(institutionId || DEFAULT_INSTITUTION_ID).trim().toLowerCase();
  return INSTITUTIONS[key] || INSTITUTIONS[DEFAULT_INSTITUTION_ID];
}

/**
 * Parses an uploaded timetable file using the adapter registered for `institutionId`.
 * Dynamically imports the institution parser so heavy dependencies (e.g. SheetJS)
 * are never loaded until actually needed.
 */
export async function parseTimetableForInstitution(institutionId, file, deps = {}) {
  const rawId = String(institutionId || DEFAULT_INSTITUTION_ID).trim().toLowerCase();
  const config = INSTITUTIONS[rawId];

  if (!config) {
    throw new Error(
      `Unsupported institution "${institutionId}". Please select a supported institution or use the Manual Class Builder.`
    );
  }

  if (!config.supportsExcelImport) {
    throw new Error(
      `Automated spreadsheet import is not yet available for ${config.name}. Please use the Manual Class Builder below to add your classes.`
    );
  }

  const fileName = String(file?.name || '').toLowerCase();
  const hasSupportedExt = config.supportedImportFormats.some(ext => fileName.endsWith(ext));
  if (!hasSupportedExt) {
    throw new Error(
      `Unsupported file format for ${config.shortName}. Please upload ${config.supportedImportFormats.join(' or ')}.`
    );
  }

  if (rawId === 'lpu') {
    const parserMod = deps.lpuParser || await import('./timetable-parser.js?v=10');
    return parserMod.parseLpuExcel(file);
  }

  throw new Error(`No parser adapter configured for ${config.name}.`);
}
