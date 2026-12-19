const test = require("node:test");
const assert = require("node:assert/strict");
const jwt = require("jsonwebtoken");
const requireAuth = require("../middleware/requireAuth");
const { getJwtSecret } = require("../utils/authConfig");
const { findOwnedEvaluation } = require("../utils/evaluationAccess");

function response() {
  return {
    statusCode: null,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

test("evaluation routes require a valid authenticated user", (t) => {
  const originalSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = "evaluation-test-secret";
  t.after(() => {
    if (originalSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalSecret;
  });
  const res = response();
  let nextCalled = false;
  requireAuth({ get: () => "", cookies: {} }, res, () => {
    nextCalled = true;
  });
  assert.equal(res.statusCode, 401);
  assert.equal(nextCalled, false);

  const token = jwt.sign({ id: "teacher-1" }, getJwtSecret());
  const req = {
    get: () => `Bearer ${token}`,
    cookies: {},
  };
  requireAuth(req, response(), () => {
    nextCalled = true;
  });
  assert.equal(req.userId, "teacher-1");
  assert.equal(nextCalled, true);
});

test("evaluation lookup is scoped to the authenticated owner", async () => {
  const id = "507f1f77bcf86cd799439011";
  const calls = [];
  const Evaluation = {
    findOne(filter) {
      calls.push(filter);
      return Promise.resolve(null);
    },
  };

  assert.equal(await findOwnedEvaluation(Evaluation, id, "teacher-1"), null);
  assert.deepEqual(calls, [{ _id: id, owner: "teacher-1" }]);
  assert.equal(await findOwnedEvaluation(Evaluation, "invalid", "teacher-1"), null);
  assert.equal(calls.length, 1);
});
