'use strict';
// Shared test settings, required at the top of every test file.
// Test fixtures use reserved test domains; let them count as CAPACITI addresses,
// and skip the DNS check for company email domains (tests run offline).
process.env.NODE_ENV = 'test';
process.env.CAPACITI_EMAIL_DOMAINS = 'capaciti.org.za,t.test,test.example';
process.env.EMAIL_DOMAIN_CHECK = 'off';
// Demo shortcuts off unless a test turns them on (the developer's .env may enable them).
process.env.DEMO_MODE = 'false';
