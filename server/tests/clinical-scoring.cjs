function words(text) {
  return text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
}

function wordErrors(reference, prediction) {
  const expected = words(reference);
  const actual = words(prediction);
  let row = Array.from({ length: actual.length + 1 }, (_, index) => index);
  expected.forEach((word, index) => {
    const previous = row;
    row = [index + 1];
    actual.forEach((candidate, column) => {
      row.push(Math.min(row[column] + 1, previous[column + 1] + 1, previous[column] + Number(word !== candidate)));
    });
  });
  return { errors: row.at(-1), referenceWords: expected.length };
}

function score(fixture, transcript, note, sourceId) {
  const claims = Object.values(note).flat();
  return {
    ...wordErrors(fixture.speechText, transcript),
    expectedFacts: fixture.facts.length,
    supportedFacts: fixture.facts.filter(({ section, pattern }) =>
      note[section].some(({ text }) => new RegExp(pattern, 'i').test(text))).length,
    claims: claims.length,
    traceableClaims: claims.filter(({ sourceIds }) => sourceIds.length && sourceIds.every((id) => id === sourceId)).length,
    flaggedClaims: claims.filter(({ text }) => fixture.forbidden.some((pattern) => new RegExp(pattern, 'i').test(text))).length,
  };
}

module.exports = { score };
