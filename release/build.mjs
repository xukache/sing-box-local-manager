import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const templates = import.meta.dirname;
const root = path.dirname(templates);
const { singBox, node } = JSON.parse(readFileSync(path.join(templates, 'versions.json'), 'utf8'));
const filename = 'Feiyu-windows-x64.zip';
const run = (cmd, args, cwd = root) => execFileSync(cmd, args, { cwd, windowsHide: true, stdio: 'inherit' });
const output = (cmd, args) => execFileSync(cmd, args, { cwd: root, windowsHide: true, encoding: 'utf8' }).trim();
const sha256 = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const commit = output('git', ['rev-parse', 'HEAD']);
const version = process.env.GITHUB_REF_TYPE === 'tag' ? process.env.GITHUB_REF_NAME : `preview-${commit.slice(0, 8)}`;
if (process.env.GITHUB_REF_TYPE === 'tag') {
  assert.match(version, /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/, 'Expected vMAJOR.MINOR.PATCH');
}
assert.equal(process.platform, 'win32', 'Build the Windows portable package on Windows x64');
const system = path.join(process.env.SystemRoot, 'System32');
const tar = path.join(system, 'tar.exe'); // Windows bsdtar supports ZIP. Git for Windows tar may not.
const temp = realpathSync(tmpdir());
const work = mkdtempSync(path.join(temp, 'feiyu-build-'));
const bundle = path.join(work, 'Feiyu');

function download(url, file, digest) {
  console.log(`Fetching ${url}`);
  run(path.join(system, 'curl.exe'), ['-q', '-fsSL', '--proto', '=https', '--retry', '3',
    '--connect-timeout', '15', '--max-time', '180', '-o', file, url]);
  assert.equal(sha256(file), digest, `SHA-256 mismatch for ${url}`);
}

function exportTracked(destination, paths) {
  const archive = path.join(work, 'tracked.tar');
  run('git', ['archive', '--format=tar', '--output=' + archive, commit, '--', ...paths]);
  run(tar, ['-xf', archive, '-C', destination]);
}

function installRuntimes() {
  const kernel = `sing-box-${singBox.version}`;
  const native = kernel + '-windows-amd64';
  const upstream = 'https://github.com/SagerNet/sing-box';
  const kernelZip = path.join(work, 'kernel.zip');
  download(`${upstream}/releases/download/v${singBox.version}/${native}.zip`, kernelZip, singBox.windowsSha256);
  run(tar, ['-xf', kernelZip, '-C', work]);
  for (const file of ['sing-box.exe', 'libcronet.dll']) {
    copyFileSync(path.join(work, native, file), path.join(bundle, file));
  }
  copyFileSync(path.join(work, native, 'LICENSE'), path.join(bundle, 'licenses', 'sing-box-LICENSE.txt'));
  const source = path.join(bundle, 'sources', kernel + '.zip');
  download(`https://codeload.github.com/SagerNet/sing-box/zip/refs/tags/v${singBox.version}`, source, singBox.sourceSha256);
  assert.equal(output(tar, ['-xOf', source, kernel + '/.github/CRONET_GO_VERSION']), singBox.cronetCommit);
  download(`https://raw.githubusercontent.com/SagerNet/cronet-go/${singBox.cronetCommit}/LICENSE`,
    path.join(bundle, 'licenses', 'cronet-go-LICENSE.txt'), singBox.cronetLicenseSha256);
  download('https://raw.githubusercontent.com/chromium/chromium/140.0.7339.80/LICENSE',
    path.join(bundle, 'licenses', 'Chromium-LICENSE.txt'), '368cca1106be99d39ecd32a38d8305585d802a475effb66380b91ffc9bcf709b');
  download('https://www.gnu.org/licenses/gpl-3.0.txt', path.join(bundle, 'licenses', 'GPL-3.0.txt'),
    '3972dc9744f6499f0f9b2dbf76696f2ae7ad8af9b23dde66d6af86c9dfb36986');

  const runtime = `node-v${node.version}-win-x64`;
  const nodeZip = path.join(work, 'node.zip');
  download(`https://nodejs.org/dist/v${node.version}/${runtime}.zip`, nodeZip, node.windowsSha256);
  run(tar, ['-xf', nodeZip, '-C', work]);
  for (const file of ['node.exe', 'LICENSE']) {
    copyFileSync(path.join(work, runtime, file), path.join(bundle, 'runtime', file));
  }
  const npm = path.join(work, runtime, 'node_modules', 'npm', 'bin', 'npm-cli.js');
  run(path.join(work, runtime, 'node.exe'), [npm, 'ci', '--omit=dev', '--ignore-scripts', '--no-bin-links',
    '--no-audit', '--no-fund', '--registry=https://registry.npmjs.org/', '--replace-registry-host=always'],
    path.join(bundle, 'manager'));
}

function render(name) {
  const values = { version, commit, kernel: singBox.version, kernelHash: singBox.windowsSha256,
    cronet: singBox.cronetCommit, node: node.version };
  return readFileSync(path.join(templates, name), 'utf8').replace(/\{\{(\w+)\}\}/g, (_, key) => {
    assert(Object.hasOwn(values, key), `Unknown template key ${key}`);
    return values[key];
  });
}

function verify(zip) {
  // Reject personal state before running any tests or creating a publishable artifact.
  const files = output(tar, ['-tf', zip]).split(/\r?\n/);
  for (const file of files) {
    assert(file.startsWith('Feiyu/') && !file.includes('..') && !file.includes('\\'), 'Unexpected ZIP entry');
    assert(!/^Feiyu\/(?:config\.json|cache\.db|local\/|manager\/(?:runtime\/|subscriptions\/|backups\/|preferences\.json|routing-policy\.json|browser-bypass\.json))/i.test(file),
      'Personal state must never be packaged');
  }
  for (const name of ['start-manager.bat', 'recover-proxy.bat', 'libcronet.dll', 'runtime/LICENSE',
    'manager/node_modules/undici/LICENSE', 'manager/node_modules/yaml/LICENSE', 'manager/public/index.html',
    'manager/public/scripts/i18n.js', 'manager/public/scripts/errors.js',
    'manager/public/assets/fonts/InterVariable.woff2', 'manager/public/assets/fonts/Inter-OFL.txt',
    'manager/public/assets/fonts/LXGWWenKaiLite-Regular.woff2', 'manager/public/assets/fonts/LXGWWenKai-OFL.txt']) {
    assert(files.includes('Feiyu/' + name), `Missing ${name}`);
  }
  const extracted = path.join(work, 'clean install');
  mkdirSync(extracted);
  run(tar, ['-xf', zip, '-C', extracted]);
  const app = path.join(extracted, 'Feiyu');
  const exe = path.join(app, 'sing-box.exe');
  const nodeExe = path.join(app, 'runtime', 'node.exe');
  assert.equal(output(nodeExe, ['--version']), 'v' + node.version);
  assert.equal(output(exe, ['version']).split(/\r?\n/)[0], 'sing-box version ' + singBox.version);
  run(exe, ['check', '-c', 'config.example.json'], app);
  // Add tests only to the extracted copy. Neither fixtures nor generated evidence enter the ZIP.
  exportTracked(app, ['manager/test']);
  run(nodeExe, ['--test', '--test-isolation=none', 'test/unit/*.test.mjs'], path.join(app, 'manager'));
}

try {
  mkdirSync(bundle);
  exportTracked(bundle, ['LICENSE', 'RUNBOOK.md', 'config.example.json', 'manager/launch.mjs',
    'manager/package.json', 'manager/package-lock.json', 'manager/src', 'manager/public']);
  for (const dir of ['licenses', 'sources', 'runtime']) mkdirSync(path.join(bundle, dir));
  installRuntimes();
  for (const name of ['start-manager.bat', 'recover-proxy.bat', 'README.txt', 'THIRD-PARTY.txt']) {
    const bom = name === 'README.txt' ? '\uFEFF' : '';
    writeFileSync(path.join(bundle, name), bom + render(name).replace(/\r?\n/g, '\r\n'));
  }
  const zip = path.join(work, filename);
  run(tar, ['-a', '-cf', zip, '-C', work, 'Feiyu']);
  verify(zip);
  const out = path.join(root, 'local', 'release-output');
  mkdirSync(out, { recursive: true });
  copyFileSync(zip, path.join(out, filename));
  writeFileSync(path.join(out, 'SHA256SUMS.txt'), `${sha256(zip)}  ${filename}\n`);
  writeFileSync(path.join(out, 'RELEASE.md'), render('RELEASE.md'));
  console.log(`Verified ${version} (${commit}) in ${out}`);
} finally {
  const dir = realpathSync(work);
  assert(path.dirname(dir) === temp && dir === work && path.basename(dir).startsWith('feiyu-build-'));
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}
