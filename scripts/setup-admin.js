#!/usr/bin/env node
const readline = require('readline');
const { setAdminPassword, ensureSecrets, getAgentSecret } = require('../server/auth');

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
});

function ask(question) {
  return new Promise((resolve) => rl.question(question, resolve));
}

async function main() {
  ensureSecrets();
  console.log('\n=== LabSync LAN — Admin Setup ===\n');
  const username = (await ask('Admin Username (default: admin): ')).trim() || 'admin';
  const password = (await ask('New Admin Password (min 8 chars): ')).trim();

  if (password.length < 8) {
    console.error('Error: Password must be at least 8 characters long.');
    rl.close();
    process.exit(1);
  }

  setAdminPassword(username, password);
  console.log(`\nAdmin credentials saved for "${username}".`);
  console.log(`Agent Secret Key (for Lab PCs): ${getAgentSecret()}`);
  console.log('Keep this key private and copy it into each Lab PC agent config.\n');
  rl.close();
}

main().catch((err) => {
  console.error(err);
  rl.close();
  process.exit(1);
});
