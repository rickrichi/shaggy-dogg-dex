import { copyFile } from 'node:fs/promises';
await copyFile(new URL('../docs/AGENT_PLATFORM.md', import.meta.url), new URL('../public/agent-platform.md', import.meta.url));
