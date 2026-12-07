#!/usr/bin/env node
import { request } from './client.mjs';

const [command, argument] = process.argv.slice(2);
const commands = { portfolio: 'get_portfolio', token: 'get_token', quote: 'get_swap_quotes', transaction: 'get_transaction', prepare: 'prepare_swap' };
try {
  if (!command || command === '--help' || command === 'help') {
    console.log('Lumsian DEX CLI\n\nSet LUMSIAN_AGENT_URL and LUMSIAN_AGENT_TOKEN in the environment.\n\ncapabilities\nportfolio <wallet>\ntoken <symbol-or-address>\ntransaction <hash>\nquote <JSON arguments>\nprepare <JSON arguments>\n\nQuote/prepare amounts are integer token base units. Prepare returns a review link; it never signs.');
  } else if (command === 'capabilities') console.log(JSON.stringify(await request('/capabilities'), null, 2));
  else {
    const name = commands[command];
    if (!name || !argument) throw new Error('Unknown command or missing argument; use --help');
    const args = command === 'portfolio' ? { wallet: argument } : command === 'token' ? { token: argument } : command === 'transaction' ? { hash: argument } : JSON.parse(argument);
    console.log(JSON.stringify((await request(`/tools/${name}`, args)).data, null, 2));
  }
} catch (error) { console.error(error instanceof Error ? error.message : 'Command failed'); process.exitCode = 1; }
