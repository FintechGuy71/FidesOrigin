const fs = require('node:fs');
const path = require('node:path');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8').replace(/\r\n/g, '\n');
// Alpine wget may try ::1 first, while both publisher bind addresses are IPv4.
const probe = ['wget', '--quiet', '--tries=1', '--spider', 'http://127.0.0.1:9090/health'];

test('the image probes the publisher on IPv4 loopback', () => {
  const image = read('Dockerfile').replace(/\\\n\s*/g, ' ');
  const command = image.match(/^HEALTHCHECK .* CMD (.+) \|\| exit 1$/m);
  expect(command[1]).toBe(probe.join(' '));
});

test.each([
  ['docker-compose.yml', 'data-publisher'],
  ['docker-compose.preview.yml', 'publisher-preview'],
])('%s uses the same IPv4 health probe', (file, service) => {
  const section = read(file).split('  ' + service + ':\n')[1].split(/^  \S/m)[0];
  const command = section.match(/^    healthcheck:\n      test: (.+)$/m);
  expect(JSON.parse(command[1])).toEqual(['CMD', ...probe]);
});

test('the publisher CI verifies a digest-pinned image without network or signing access at runtime', () => {
  const workflow = read('../.github/workflows/data-publisher-test.yml');
  const smoke = workflow.split('name: Verify standalone publisher image')[1];
  expect(smoke).toBeDefined();
  expect(smoke).toContain("matrix.node-version == '22'");
  expect(smoke).toContain('docker build');
  expect(smoke).toContain('sha256:');
  expect(smoke).toContain('docker run --rm --detach --network none');
  expect(smoke).toContain('trap ');
  for (const flag of ['PUBLISHER_FATF_ONLY', 'FATF_READ_ONLY', 'DRY_RUN', 'FATF_DRY_RUN']) {
    expect(smoke).toContain('-e ' + flag + '=true');
  }
  expect(smoke).toContain('.State.Health.Status');
  expect(smoke).toContain('127.0.0.1:9090/ready');
  expect(smoke).not.toMatch(/secrets\.|--env-file|--publish|--privileged|:latest|PRIVATE_KEY|docker push/);
});
