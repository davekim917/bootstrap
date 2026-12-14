import { main as codex } from './codex-guard';
import { main as agy } from './agy-guard';

if (process.argv[2] === '--agy') agy();
else codex();
