// Checks GitHub for a newer release and, if there is one, tells the app so it
// can show a "new version" banner with a download link. Nothing is installed
// on its own: Gus clicks, downloads, and runs the new installer.

export const REPO = 'zenilsolutions/sawzilla-team-scoreboard';

/** Compare "1.2.3" style versions: >0 if a is newer than b. */
export function compareVersions(a, b) {
  const pa = String(a).replace(/^v/, '').split('.').map(Number);
  const pb = String(b).replace(/^v/, '').split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  return 0;
}

/** Ask GitHub for the latest release. Returns {newer, version, url} or {newer:false}. */
export async function checkForUpdate(current) {
  try {
    const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'sawzilla-scoreboard' },
    });
    if (!res.ok) return { newer: false };
    const rel = await res.json();
    const version = String(rel.tag_name || '').replace(/^v/, '');
    return { newer: compareVersions(version, current) > 0, version, url: rel.html_url };
  } catch {
    return { newer: false };
  }
}
