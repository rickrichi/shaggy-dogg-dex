"""Operational configuration only. No strategy code, signing or order submission.

Plan is read-only; apply is explicitly gated and restarts the shared authority.
The existing runtime remains responsible for exact-plan simulation, gas accounting,
retained-profit enforcement and inclusion. A positive floor is not a profit promise.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import stat
import subprocess
import tempfile
import time
import urllib.request
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
from pathlib import Path

CONFIG = Path('/etc/mev-authority/arb-ethereum.env')
CONTAINER = 'mev-authority'
ENTRY = '/app/services/arb/dist/arb.mjs'
INTEGER_KEYS = (
    'ARB_MIN_NET_WEI_ETHEREUM', 'ARB_MIN_NET_WEI_BASE', 'ARB_BACKRUN_MIN_NET_WEI',
    'ARB_MAX_BRIBE_WEI', 'ARB_DAILY_LOSS_LIMIT_WEI',
)
FRACTION_KEYS = ('ARB_BID_FRACTION', 'ARB_BACKRUN_BID_FRACTION')
CONTROL_KEYS = ('ARB_MAX_CONSECUTIVE_FAILURES',)
BUILDER_LIST_KEYS = ('ARB_BACKRUN_BUILDERS',)
# Exact case-sensitive builder names from live flashbots/dowg builder-registrations.json (space-free subset).
REGISTERED_MEV_SHARE_BUILDERS = frozenset((
    'flashbots', 'Titan', 'beaverbuild.org', 'Quasar', 'rsync', 'bloXroute',
    'Eureka', 'JetBuilder', 'Bombora', 'Loki', 'f1b.io', 'payload',
    'builder0x69', 'BTCS', 'Blockbeelder', 'EigenPhi', 'tbuilder', 'bobthebuilder',
))
EDITABLE = frozenset((*INTEGER_KEYS, *FRACTION_KEYS, *CONTROL_KEYS, *BUILDER_LIST_KEYS))
LINE = re.compile(r'^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$')


def parse_env(text: str) -> dict[str, str]:
    fields: dict[str, str] = {}
    for line in text.splitlines():
        match = LINE.fullmatch(line)
        if match:
            key, value = match.groups()
            if key in EDITABLE and key in fields:
                raise ValueError('Duplicate economic setting: ' + key)
            fields[key] = value.strip('"\'')
    return fields


def validate(settings: dict[str, str]) -> list[str]:
    problems = []
    for key in INTEGER_KEYS:
        value = settings.get(key, '')
        if not re.fullmatch(r'[0-9]+', value) or not 0 < int(value) < 2**256:
            problems.append(key + ' must be an explicit positive wei integer')
    for key in FRACTION_KEYS:
        try:
            value = Decimal(settings.get(key, ''))
            if not value.is_finite() or not Decimal(0) < value < Decimal(1):
                raise ValueError()
        except (ValueError, InvalidOperation):
            problems.append(key + ' must be finite and strictly between 0 and 1')
    for key in CONTROL_KEYS:
        value = settings.get(key, '')
        if not re.fullmatch(r'[0-9]+', value) or not 1 <= int(value) <= 1000:
            problems.append(key + ' must be an integer from 1 through 1000')
    for key in BUILDER_LIST_KEYS:
        value = settings.get(key, '')
        if value == '':
            continue
        parts = value.split(',')
        if len(parts) > 32 or len(set(parts)) != len(parts):
            problems.append(key + ' must contain 1-32 unique comma-separated builder names')
            continue
        unknown = [p for p in parts if not re.fullmatch(r'[A-Za-z0-9._-]{1,40}', p) or p not in REGISTERED_MEV_SHARE_BUILDERS]
        if unknown:
            problems.append(key + ' contains unrecognized or wrong-case MEV-Share builders: ' + ', '.join(unknown))
    return problems


def render(text: str, changes: dict[str, str]) -> str:
    if not set(changes).issubset(EDITABLE):
        raise ValueError('Only economic limits may be changed')
    if any('\n' in value or '\r' in value for value in changes.values()):
        raise ValueError('Multiline settings are forbidden')
    pending = dict(changes)
    lines = []
    for line in text.splitlines(keepends=True):
        match = LINE.fullmatch(line.rstrip('\r\n'))
        if match and match.group(1) in pending:
            key = match.group(1)
            ending = '\r\n' if line.endswith('\r\n') else '\n'
            lines.append(key + '=' + pending.pop(key) + ending)
        else:
            lines.append(line)
    result = ''.join(lines)
    if pending and result and not result.endswith('\n'):
        result += '\n'
    return result + ''.join(key + '=' + value + '\n' for key, value in sorted(pending.items()))


def docker(*args: str) -> bytes:
    return subprocess.check_output(['docker', *args], stderr=subprocess.PIPE)


def atomic_write(path: Path, data: bytes, owner: os.stat_result) -> None:
    fd, name = tempfile.mkstemp(prefix='.positive-arbitrage-', dir=path.parent)
    try:
        with os.fdopen(fd, 'wb') as handle:
            os.fchmod(handle.fileno(), stat.S_IMODE(owner.st_mode))
            os.fchown(handle.fileno(), owner.st_uid, owner.st_gid)
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(name, path)
    finally:
        if os.path.exists(name):
            os.unlink(name)


def live_evidence() -> dict[str, object]:
    try:
        url = 'https://dex.lumsian.com/api/mev/arb/summary'
        with urllib.request.urlopen(url, timeout=15) as response:
            summary = json.load(response)
        backrun = summary.get('backrun') or {}
        execution = backrun.get('sessionExecution') or {}
        return {'startedAt': summary.get('startedAt'), 'backrunSession': {
            key: execution.get(key) for key in ('attempts', 'accepted', 'landed', 'reverted', 'pending')
        }, 'risk': backrun.get('risk')}
    except Exception:
        return {'unavailable': True}


def verify_child(expected: dict[str, str]) -> bool:
    # Inspect only this child's numeric settings; never print its environment or keys.
    script = r"""
const fs=require('node:fs');
const expected=JSON.parse(process.argv[1]);
const entry=process.argv[2];
for(const pid of fs.readdirSync('/proc').filter(p=>/^\d+$/.test(p))){
 try{
  const args=fs.readFileSync('/proc/'+pid+'/cmdline','utf8').split('\0').filter(Boolean);
  if(!args.slice(1).includes(entry)) continue;
  const env=Object.fromEntries(fs.readFileSync('/proc/'+pid+'/environ','utf8').split('\0').filter(Boolean).map(v=>{const i=v.indexOf('=');return[v.slice(0,i),v.slice(i+1)];}));
  if(Object.entries(expected).every(([k,v])=>env[k]===v)){console.log('verified');process.exit(0);}
 }catch{}
}
process.exit(1);
"""
    try:
        return docker('exec', CONTAINER, 'node', '-e', script, json.dumps(expected), ENTRY).strip() == b'verified'
    except subprocess.CalledProcessError:
        return False


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--expected-runtime-sha256', required=True)
    options = (
        ('min-net-wei-ethereum', 'ARB_MIN_NET_WEI_ETHEREUM'),
        ('min-net-wei-base', 'ARB_MIN_NET_WEI_BASE'),
        ('backrun-min-net-wei', 'ARB_BACKRUN_MIN_NET_WEI'),
        ('max-bribe-wei', 'ARB_MAX_BRIBE_WEI'),
        ('daily-loss-limit-wei', 'ARB_DAILY_LOSS_LIMIT_WEI'),
        ('max-consecutive-failures', 'ARB_MAX_CONSECUTIVE_FAILURES'),
        ('backrun-builders', 'ARB_BACKRUN_BUILDERS'),
    )
    for option, _ in options:
        parser.add_argument('--' + option)
    parser.add_argument('--apply', action='store_true')
    parser.add_argument('--restart-authority', action='store_true')
    args = parser.parse_args()
    if not re.fullmatch(r'[a-f0-9]{64}', args.expected_runtime_sha256):
        parser.error('Expected runtime hash must be 64 lowercase hex digits')
    if args.apply and not args.restart_authority:
        parser.error('Applying requires --restart-authority; other strategies share this container')
    if args.apply and any(getattr(args, option.replace('-', '_')) is None for option, key in options if key in INTEGER_KEYS):
        parser.error('Applying requires all five wei limits explicitly; no spending limits are guessed')
    original = CONFIG.read_bytes()
    current = parse_env(original.decode())
    changes = {key: getattr(args, option.replace('-', '_')) for option, key in options if getattr(args, option.replace('-', '_')) is not None}
    proposed = {**current, **changes}
    problems = validate(proposed)
    container = json.loads(docker('inspect', CONTAINER))[0]
    code = docker('exec', CONTAINER, 'cat', ENTRY)
    runtime_hash = hashlib.sha256(code).hexdigest()
    required_controls = ('ARB_MIN_NET_WEI_', 'ARB_BACKRUN_MIN_NET_WEI', 'ARB_DAILY_LOSS_LIMIT_WEI', 'ARB_MAX_BRIBE_WEI', 'ARB_MAX_CONSECUTIVE_FAILURES', 'ARB_BACKRUN_BUILDERS')
    missing_controls = [key for key in required_controls if key.encode() not in code]
    if runtime_hash != args.expected_runtime_sha256:
        problems.append('Runtime hash changed; review the deployed build before applying')
    if missing_controls:
        problems.append('Runtime is missing required controls: ' + ', '.join(missing_controls))
    if not container['State']['Running']:
        problems.append('Authority container is not running')
    # Whitelist only. Never emit raw config, RPC URLs, keys or live confirmations.
    safe_current = {
        key: value for key, value in current.items()
        if (key in EDITABLE and re.fullmatch(r'[0-9.]+', value))
        or (key in BUILDER_LIST_KEYS and re.fullmatch(r'[A-Za-z0-9._,-]+', value))
    }
    print(json.dumps({'mode': 'apply' if args.apply else 'plan', 'runtimeSha256': runtime_hash,
        'currentEconomicSettings': safe_current, 'changes': changes, 'validationProblems': problems,
        'liveEvidence': live_evidence(), 'restartScope': 'Shared mev-authority container and its strategies',
        'profitMeaning': 'Positive expected retained profit; realized profit and inclusion are not guaranteed'}, indent=2), flush=True)
    if not args.apply:
        return 0
    if problems:
        raise ValueError('Configuration validation failed; nothing changed')
    import fcntl  # Linux only; importing this module for offline validation stays portable.
    with CONFIG.with_name('.positive-arbitrage.lock').open('w') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if CONFIG.read_bytes() != original or json.loads(docker('inspect', CONTAINER))[0]['Id'] != container['Id']:
            raise ValueError('Configuration/container changed during inspection; nothing changed')
        owner = CONFIG.stat()
        if stat.S_IMODE(owner.st_mode) & 0o077:
            raise ValueError('Configuration contains credentials and must be owner-only before applying')
        stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S%fZ')
        backup = CONFIG.with_name(CONFIG.name + '.before-positive-' + stamp)
        fd = os.open(backup, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        with os.fdopen(fd, 'wb') as handle:
            handle.write(original)
            handle.flush()
            os.fsync(handle.fileno())
        try:
            atomic_write(CONFIG, render(original.decode(), changes).encode(), owner)
            docker('restart', '--time', '30', CONTAINER)
            for _ in range(60):
                if verify_child(changes):
                    print(json.dumps({'applied': True, 'childEnvironmentVerified': True, 'backup': str(backup)}))
                    return 0
                time.sleep(2)
            raise RuntimeError('Arbitrage child did not load the requested settings')
        except Exception:
            atomic_write(CONFIG, original, owner)
            try:
                docker('restart', '--time', '30', CONTAINER)
            finally:
                print('Previous configuration restored; inspect service health before any further changes.')
            raise
    return 1


if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except (ValueError, RuntimeError) as error:
        raise SystemExit(str(error)) from None
    except Exception:
        # Subprocess/transport errors may contain provider details; keep CLI output private.
        raise SystemExit('Operation failed; inspect the service locally. No credentials are printed.') from None
