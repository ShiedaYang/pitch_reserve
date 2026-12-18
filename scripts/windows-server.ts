import {resolve} from 'node:path';
import {supervise} from '../src/supervisor.ts';

// Owned by the tray application. A closed pipe also covers an unexpected
// launcher exit. The supervisor saves the current session on normal shutdown.
const root=resolve(import.meta.dirname,'..');
const stop=()=>process.emit('SIGTERM');
process.stdin.once('end',stop);
process.stdin.once('error',stop);
process.stdin.resume();
try {
  process.exitCode=await supervise({
    entry:resolve(root,'src/server.ts'),cwd:root,
    onReady:()=>process.stdout.write('PITCH_READY\n')
  });
}finally{
  process.stdin.destroy();
}
