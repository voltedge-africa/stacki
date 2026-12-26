// Where the search for a dev server's port starts. The app starts from a port that is the project's own
// (devServerChecks.ts, previewPort). Suites run side by side on copies of one fixture, so they ask instead for any port
// the system has free, with WEBSTUDIO_DEV_SERVER_PORT=0.
//
// The system is asked here and Astro is told the answer, rather than passing `--port 0` on: where Astro puts its server
// in the background (it does when an agent runs it) a port of 0 is dropped and its default is taken instead.
import net from 'node:net';
import { assert } from '../../shared/core/assert';

export function devServerPortStart(environment: NodeJS.ProcessEnv, preferred: () => number): Promise<number> {
  return environment['WEBSTUDIO_DEV_SERVER_PORT'] === '0' ? systemPort() : Promise.resolve(preferred());
}

function systemPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      assert(typeof address === 'object', 'systemPort: a network server has a network address');
      assert(address !== null, 'systemPort: a listening server has an address');
      server.close(() => resolve(address.port));
    });
  });
}
