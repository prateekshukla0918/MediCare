const { spawnSync, execFileSync } = require('node:child_process');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { cases } = require('./fixtures/clinical-eval-v2.json');

const directory = mkdtempSync(join(tmpdir(), 'mediconnect-clinical-eval-'));
try {
  let failures = 0;
  for (const fixture of cases) {
    const speech = join(directory, `${fixture.id}.aiff`);
    const audio = join(directory, `${fixture.id}.webm`);
    execFileSync('say', ['-v', fixture.voice, '-o', speech, fixture.speechText]);
    execFileSync('ffmpeg', ['-loglevel', 'error', '-i', speech, '-ac', '1', '-c:a', 'libopus', audio]);
    const evaluation = spawnSync(process.execPath, ['--test', 'tests/auth-http.test.cjs'], {
      env: { ...process.env, TEST_LIVE_AI: 'true', TEST_CLINICAL_CASE: fixture.id, TEST_AUDIO_WEBM: audio },
      stdio: 'inherit',
    });
    if (evaluation.error) throw evaluation.error;
    if (evaluation.status !== 0) failures++;
  }
  console.log(`Clinical workflow cases passed: ${cases.length - failures}/${cases.length}. Clinician approval pending.`);
  process.exitCode = Number(failures !== 0);
} finally {
  rmSync(directory, { recursive: true, force: true });
}
