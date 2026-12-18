// Compatibility shim for existing Windows Startup shortcuts (SingBoxLocalManager.lnk).
import { launch } from './src/cli/launch.mjs';

launch().catch(error => { console.error(error.message); process.exitCode = 1; });
