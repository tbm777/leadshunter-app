// The app address the report scripts talk to: the LH_API variable. A copy of this repository without it stops here,
// so it never sends its key to another install.
const own = process.env.GITHUB_REPOSITORY === 'tbm777/leadshunter-app' ? 'https://leadshunter.thebatsystems.workers.dev' : '';
export const API = (process.env.LH_API || own).replace(/\/$/, '');
if (!API) { console.log('Skipped: set the LH_API variable to your app address first (SETUP.md, step 6).'); process.exit(0); }
