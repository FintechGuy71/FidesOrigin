'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { downloadWithResume } = require('../src/services/resilientDownload');

function listen(handler) {
  const server = http.createServer(handler);
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

test('download rejects oversized bodies without replacing the destination', async () => {
  const server = await listen((req, res) => {
    if (req.method === 'HEAD') return res.end();
    res.writeHead(200, { 'Content-Length': '100' });
    res.end('too-large');
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fides-download-limit-'));
  try {
    const destination = path.join(dir, 'source.txt');
    await assert.rejects(
      downloadWithResume(`http://127.0.0.1:${server.address().port}/`, destination, { allowHttp: true, attempts: 1, maxBytes: 4 }),
      /byte limit/
    );
    assert.equal(fs.existsSync(destination), false);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('download rejects a concurrent writer and removes the lock on completion', async () => {
  const server = await listen((req, res) => {
    if (req.method === 'HEAD') return res.end();
    res.end('abc');
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fides-download-lock-'));
  const destination = path.join(dir, 'source.txt');
  try {
    const lockPath = `${destination}.lock`;
    fs.writeFileSync(lockPath, 'occupied');
    await assert.rejects(
      downloadWithResume(`http://127.0.0.1:${server.address().port}/`, destination, { allowHttp: true, attempts: 1 }),
      /Another download/
    );
    fs.rmSync(lockPath);
    await downloadWithResume(`http://127.0.0.1:${server.address().port}/`, destination, { allowHttp: true, attempts: 1 });
    assert.equal(fs.existsSync(lockPath), false);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('cross-origin redirects strip credentials', async () => {
  let receivedAuthorization;
  const target = await listen((req, res) => {
    if (req.method === 'HEAD') return res.end();
    receivedAuthorization = req.headers.authorization;
    res.end('abc');
  });
  const redirect = await listen((req, res) => {
    res.writeHead(302, { Location: `http://127.0.0.1:${target.address().port}/` });
    res.end();
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fides-download-redirect-'));
  try {
    await downloadWithResume(`http://127.0.0.1:${redirect.address().port}/`, path.join(dir, 'source.txt'), {
      allowHttp: true,
      attempts: 1,
      headers: { Authorization: 'Bearer secret' },
    });
    assert.equal(receivedAuthorization, undefined);
  } finally {
    redirect.close();
    target.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
