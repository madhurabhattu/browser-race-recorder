import { recorderServer } from './server.ts';
const port = Number(process.argv[2] ?? 4173);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Provide a valid port.');
const server = recorderServer();
server.listen(port, '127.0.0.1', () => {
  const address = server.address();
  if (address && typeof address !== 'string') console.log('Browser Race Recorder: http://127.0.0.1:' + address.port);
});
