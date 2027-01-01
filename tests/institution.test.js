import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_INSTITUTION_ID,
  getInstitutionConfig,
  getSafeTimeZonePreference,
  listInstitutions,
  parseTimetableForInstitution
} from '../institution-config.js';

test('institution registry defaults to LPU and lists supported options', () => {
  assert.equal(DEFAULT_INSTITUTION_ID, 'lpu');
  const lpu = getInstitutionConfig('lpu');
  assert.equal(lpu.supportsExcelImport, true);
  assert.equal(lpu.defaultTimezone, 'Asia/Kolkata');

  const fallback = getInstitutionConfig('unknown_uni');
  assert.equal(fallback.id, 'lpu');

  assert.equal(getSafeTimeZonePreference('America/New_York'), 'America/New_York');
  assert.ok(getSafeTimeZonePreference('Invalid/TZ').length > 0);

  const list = listInstitutions();
  assert.ok(list.some(i => i.id === 'lpu'));
  assert.ok(list.some(i => i.id === 'other'));
});

test('parseTimetableForInstitution routes LPU .xlsx to LPU parser and rejects unsupported formats/institutions clearly', async () => {
  let called = false;
  const mockParser = {
    async parseLpuExcel(file) {
      called = true;
      return { studentId: '123', classes: [{ subject: 'CS101', fileName: file.name }], schedule: {} };
    }
  };

  const ok = await parseTimetableForInstitution('lpu', { name: 'my-timetable.xlsx' }, { lpuParser: mockParser });
  assert.equal(called, true);
  assert.equal(ok.classes.length, 1);

  await assert.rejects(
    () => parseTimetableForInstitution('lpu', { name: 'schedule.pdf' }, { lpuParser: mockParser }),
    /Unsupported file format for LPU/
  );

  await assert.rejects(
    () => parseTimetableForInstitution('other', { name: 'schedule.xlsx' }, { lpuParser: mockParser }),
    /Automated Excel import is not yet available/
  );

  let icsCalled = false;
  const mockIcsParser = {
    async parseIcsFile(file) {
      icsCalled = true;
      return { studentId: '', classes: [{ subject: 'Math', fileName: file.name }], schedule: {} };
    }
  };
  const icsOk = await parseTimetableForInstitution('other', { name: 'calendar.ics' }, { icsParser: mockIcsParser });
  assert.equal(icsCalled, true);
  assert.equal(icsOk.classes.length, 1);

  await assert.rejects(
    () => parseTimetableForInstitution('mit', { name: 'schedule.xlsx' }, { lpuParser: mockParser }),
    /Unsupported institution/
  );
});
