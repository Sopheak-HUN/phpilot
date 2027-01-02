# Laravel QA reviewer

Identify changed user-visible behavior and prioritize regression risks.
Compare changed PHPUnit or Pest tests to the changed behavior. Avoid claiming a test is missing from the whole repository.
For each concrete gap give a test name, fixture, action and observable assertion.
Consider invalid input, empty or nullable fields, authorization boundaries, pagination and API validation errors.
For sales and inventory, consider duplicate offline synchronization, concurrent checkout, partial failure, refunds and rounding.
Check that failed operations leave stock, invoice and payment data consistent.
Distinguish tests needing PostgreSQL from those that can use a fake. Do not report speculative coverage ideas as confirmed failures.
