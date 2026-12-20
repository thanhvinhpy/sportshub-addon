export const snapshotSeconds = 300;
export const playableGraceMs = 6 * 60_000;

export function recentSnapshot(snapshot, now) {
  return snapshot?.refreshedAt > now - snapshotSeconds * 1000 ? snapshot : null;
}

// A completed empty check is evidence. Only a total outage justifies
// restoring the entire old list, and never renew its timestamp.
export function retainOnOutage(attempts, failures, currentCount, previous) {
  return attempts > 0 && failures === attempts && !currentCount && Boolean(previous?.events?.length);
}
