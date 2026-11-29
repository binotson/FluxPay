// Deterministic environment for automated tests. TEST VALUES ONLY.
process.env.APP_ENV ??= "test";
process.env.APP_URL ??= "http://localhost:3000";
// Never connected to: tests inject a PGlite database through the container.
process.env.DATABASE_URL ??= "postgresql://test:test@127.0.0.1:1/fluxpay_test_unused";
process.env.HASH_SECRET ??= "test-only-hash-secret-0123456789abcdef";
process.env.LOG_LEVEL ??= "error";
// Fixed 32-byte TEST key for field encryption (electricity tokens).
process.env.FIELD_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");
