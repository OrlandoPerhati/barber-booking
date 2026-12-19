const test = require('node:test');
const assert = require('node:assert/strict');
const { rateLimit } = require('../lib/rate-limit');

function fakeRes() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
}

test('allows requests up to the limit, then responds 429', () => {
  const limiter = rateLimit({ windowMs: 60000, max: 2 });
  const req = { ip: '1.2.3.4' };
  let passed = 0;

  for (let i = 0; i < 3; i++) {
    limiter(req, fakeRes(), () => passed++);
  }

  assert.equal(passed, 2);

  const res = fakeRes();
  limiter(req, res, () => passed++);
  assert.equal(res.statusCode, 429);
  assert.ok(res.headers['Retry-After'] > 0);
});

test('tracks clients separately and honours skip()', () => {
  const limiter = rateLimit({ windowMs: 60000, max: 1, skip: req => req.admin });
  let passed = 0;

  limiter({ ip: 'a' }, fakeRes(), () => passed++);
  limiter({ ip: 'b' }, fakeRes(), () => passed++);
  limiter({ ip: 'a', admin: true }, fakeRes(), () => passed++);
  limiter({ ip: 'a', admin: true }, fakeRes(), () => passed++);

  assert.equal(passed, 4);
});
