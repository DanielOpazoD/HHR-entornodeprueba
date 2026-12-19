const { HttpsError } = require('firebase-functions/v2/https');

const hash = /^[a-f0-9]{64}$/;
const invalid = () => new HttpsError('invalid-argument', 'Resumen de laboratorio inválido.');
const text = (value, size) =>
  typeof value === 'string' && value.length <= size && ![...value].some(c => c.charCodeAt(0) < 32);
const validTest = row =>
  Array.isArray(row) && text(row[0], 100) && text(row[1], 128) && row[1].trim() && text(row[2], 48);

function reportOf(report) {
  const { id, at, label, values } = report ?? {};
  if (
    typeof id !== 'string' ||
    !hash.test(id) ||
    !Number.isSafeInteger(at) ||
    at <= 0 ||
    !text(label, 40) ||
    !label ||
    !Array.isArray(values) ||
    !values.length ||
    values.length > 500 ||
    !values.every(row => validTest(row) && row.length === 4 && text(row[3], 100) && row[3].trim())
  )
    throw invalid();
  return { id, at, label, values };
}

// Snapshot derived from verified Syslab reports. It never updates the census or clinical record.
function createEpisodeLabs({ firestore, authorize, assertWriteAccess, now }) {
  return async data => {
    const { episode, action } = data;
    if (typeof episode !== 'string' || !hash.test(episode)) throw invalid();
    const actor = await authorize(data);
    const ref = firestore.collection('hhr_episode_labs').doc(episode);
    const incoming = action === 'labs-sync' ? data.reports : [];
    if (
      !Array.isArray(incoming) ||
      incoming.length > 24 ||
      (action === 'labs-sync' && !incoming.length)
    )
      throw invalid();
    const reports = incoming.map(reportOf);
    if (
      action === 'labs-select' &&
      (!Array.isArray(data.selected) ||
        !data.selected.length ||
        data.selected.length > 10 ||
        !data.selected.every(row => validTest(row) && row.length === 3))
    )
      throw invalid();
    return firestore.runTransaction(async tx => {
      await assertWriteAccess(actor, tx);
      const current = (await tx.get(ref)).data();
      const snapshot = current
        ? JSON.parse(current.text)
        : { reports: [], selected: null, syncedAt: null };
      if (action === 'labs-read') return snapshot;
      if (action === 'labs-select') {
        const keys = new Set(
          snapshot.reports.flatMap(report =>
            report.values.map(row => JSON.stringify(row.slice(0, 3)))
          )
        );
        if (!data.selected.every(row => keys.has(JSON.stringify(row)))) throw invalid();
        snapshot.selected = data.selected;
      } else {
        const byId = new Map(snapshot.reports.map(report => [report.id, report]));
        for (const report of reports) byId.set(report.id, report);
        snapshot.reports = [...byId.values()].sort((a, b) => b.at - a.at).slice(0, 48);
        snapshot.syncedAt = now();
      }
      const content = JSON.stringify(snapshot);
      if (Buffer.byteLength(content) > 750000) throw invalid();
      const updatedAt = now();
      const expireAt = new Date(updatedAt + 90 * 24 * 60 * 60 * 1000);
      tx.set(ref, { text: content, updatedBy: actor.auth.uid, updatedAt, expireAt });
      return snapshot;
    });
  };
}

module.exports = { createEpisodeLabs };
