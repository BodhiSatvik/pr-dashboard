// GitHub provider: STUB. Same interface as providers/fixture.js; every method throws until you fill it in.
// Run with: node server.js --provider=github
//
// What each method must return is the data contract in README.md. Notes for the real version:
// - Read the token from the gh CLI at run time; store nothing.
// - getState().pullRequests: open PRs you authored, plus ones merged or closed recently (the page lists them
//   under "Merged or closed"). Compute `allowed` per PR from GitHub's answer (mergeability, branch protection,
//   your permission). The server refuses any action whose flag is false, and refuses PRs that are not in the list.
// - getState().issues and .boards: issues assigned to you, with each one's Projects (v2) board and Status value.
// - getEvents(sinceCursor): events the state diff cannot see (who requested a review, who moved an issue).
//   Return { events: [], cursor } if you have none; the server also diffs state between polls.
// - runAction(name, args): name is update-branch, rerun-ci, merge (args.method: squash|merge|rebase) or reply
//   (args.body). Return { ok, message }; message is shown to you as is.

const notImplemented = () => { throw new Error('providers/github.js is not implemented yet'); };

export default function createProvider() {
  return {
    async getState() { notImplemented(); },
    async getEvents(sinceCursor) { notImplemented(); },
    async runAction(name, args) { notImplemented(); },
  };
}
