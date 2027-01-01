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
    supportedImportFormats: ['.xlsx', '.xls', '.ics'],
    importLabel: 'LPU Excel (.xlsx/.xls) or iCalendar (.ics)',
    supportsExcelImport: true,
    supportsIcsImport: true
  },
  other: {
    id: 'other',
    name: 'Other University / Custom Schedule',
    shortName: 'Custom',
    defaultTimezone: 'UTC',
    supportedImportFormats: ['.ics'],
    importLabel: 'Universal Calendar (.ics from Google, Apple, Outlook)',
    supportsExcelImport: false,
    supportsIcsImport: true
  }
};

export function listInstitutions() {
  return Object.values(INSTITUTIONS);
}

export function getInstitutionConfig(institutionId) {
  const key = String(institutionId || DEFAULT_INSTITUTION_ID).trim().toLowerCase();
  return INSTITUTIONS[key] || INSTITUTIONS[DEFAULT_INSTITUTION_ID];
}

export function getSafeTimeZonePreference(tz) {
  const candidate = String(tz || '').trim();
  if (candidate) {
    try {
      Intl.DateTimeFormat('en-US', { timeZone: candidate }).format(new Date());
      return candidate;
    } catch {
      // fall through
    }
  }
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Kolkata';
  } catch {
    return 'Asia/Kolkata';
  }
}

export const COMMON_TIMEZONES = [
  'Asia/Kolkata',
  'UTC',
  'America/New_York',
  'America/Chicago',
  'America/Los_Angeles',
  'Europe/London',
  'Europe/Berlin',
  'Asia/Singapore',
  'Australia/Sydney'
];

/**
 * Parses an uploaded timetable file using the adapter registered for `institutionId`.
 * Dynamically imports the institution/calendar parser so heavy dependencies (e.g. SheetJS)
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

  const fileName = String(file?.name || '').toLowerCase();
  const isIcs = fileName.endsWith('.ics');
  const isExcel = fileName.endsWith('.xlsx') || fileName.endsWith('.xls');

  if (isIcs && config.supportsIcsImport) {
    const icsMod = deps.icsParser || await import('./ics-parser.js');
    return icsMod.parseIcsFile(file, {
      targetTimeZone: deps.targetTimeZone || undefined
    });
  }

  if (isExcel && !config.supportsExcelImport) {
    throw new Error(
      `Automated Excel import is not yet available for ${config.name}. Please export your calendar as .ics or use the Manual Class Builder below.`
    );
  }

  const hasSupportedExt = config.supportedImportFormats.some(ext => fileName.endsWith(ext));
  if (!hasSupportedExt) {
    throw new Error(
      `Unsupported file format for ${config.shortName}. Please upload ${config.supportedImportFormats.join(', ')}.`
    );
  }

  if (rawId === 'lpu' && isExcel) {
    const parserMod = deps.lpuParser || await import('./timetable-parser.js?v=10');
    return parserMod.parseLpuExcel(file);
  }

  throw new Error(`No parser adapter configured for ${config.name}.`);
}
