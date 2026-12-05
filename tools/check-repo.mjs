#!/usr/bin/env node
// Guard against versioning caches, downloads and large generated files (no dependency).
//   node tools/check-repo.mjs            files staged for the next commit (pre-commit hook)
//   node tools/check-repo.mjs --push     every file added by the commits not yet pushed (pre-push hook)
// Hooks: `git config core.hooksPath .githooks` (once per clone). Limit: MBF_MAX_FILE_MB (default 2).
// A deliberate exception: `git commit --no-verify` / `git push --no-verify`.
import { execFileSync } from 'node:child_process';

const MAX_BYTES = Number(process.env.MBF_MAX_FILE_MB || 2) * 1024 * 1024;
// Paths that must never be versioned: runtime caches, downloads, reports, credentials, archives and databases.
const FORBIDDEN = [
    [/(^|\/)\.cache\//, 'cache de l’outil'],
    [/^app\/networks\/[^/]+\/proxy-cors\/cache\//, 'cache des proxys (reconstruit à la demande)'],
    [/^tools\/mbf-catalog\/reports\//, 'rapports générés'],
    [/(^|\/)(secrets\.php|\.env(\..*)?)$/, 'identifiants'],
    [/\.(zip|gz|tgz|7z|rar|pb|sqlite|sqlite3|db|log|tmp)$/i, 'archive, base de données, journal ou fichier temporaire']
];
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });

function stagedFiles() {
    const names = git('diff', '--cached', '--name-only', '--diff-filter=AMR', '-z').split('\0').filter(Boolean);
    return names.map(name => {
        const [mode, sha] = git('ls-files', '-s', '--', name).trim().split(/\s+/);
        return { name, sha, mode };
    }).filter(item => item.sha);
}

// Objects of the commits that no remote branch contains yet (what a push would upload).
function pushedFiles() {
    const out = [];
    const seen = new Set();
    for (const line of git('rev-list', '--objects', 'HEAD', '--not', '--remotes').split('\n')) {
        const [sha, ...rest] = line.split(' ');
        const name = rest.join(' ');
        if (!sha || !name || seen.has(sha)) continue;
        seen.add(sha);
        out.push({ name, sha });
    }
    return out.filter(item => git('cat-file', '-t', item.sha).trim() === 'blob');
}

const push = process.argv.includes('--push');
const files = push ? pushedFiles() : stagedFiles();
const problems = [];
for (const item of files) {
    const reason = FORBIDDEN.find(([pattern]) => pattern.test(item.name))?.[1];
    const size = Number(git('cat-file', '-s', item.sha).trim());
    if (reason) problems.push(`${item.name} : ${reason}`);
    else if (size > MAX_BYTES) problems.push(`${item.name} : ${(size / 1048576).toFixed(1)} Mo (limite ${MAX_BYTES / 1048576} Mo)`);
}

if (problems.length) {
    console.error((push ? 'Push refusé' : 'Commit refusé') + ' : fichiers qui ne doivent pas être versionnés\n  ' + problems.join('\n  ') +
        '\nRetirer ces fichiers (git rm --cached <fichier>) et vérifier .gitignore. Exception volontaire : --no-verify.');
    process.exit(1);
}
