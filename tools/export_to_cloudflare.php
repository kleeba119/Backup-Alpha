<?php
/**
 * export_to_cloudflare.php - turns the data of the OLD PHP panel (MySQL) into SQL files for the Cloudflare panel (D1).
 *
 * HOW TO USE
 *   1. Copy this file into the folder of the OLD panel (the one that has db.php and config.php).
 *   2. Run it there:   C:\xampp\php\php.exe export_to_cloudflare.php        (or:  php export_to_cloudflare.php)
 *   3. A folder  d1-import/  appears with numbered .sql files, import.bat / import.sh and new-passwords.csv.
 *   4. Copy that folder next to the Cloudflare project, run  import.bat  (Windows)  or  sh import.sh  (Linux/Mac).
 *
 * WHAT IS COPIED: users (+balances), ranges (+prices), numbers (+who holds them), per-user rates, every received OTP (all databases),
 * the daily counters, CLI Lookup data, panel name / day-start hour.
 * WHAT IS NOT COPIED: passwords (a different hashing is used - every user gets a NEW random password, see new-passwords.csv)
 * and the Lamix API key (type it again in Lamix Settings).
 * Nothing is changed in the old panel; this script only reads.
 */
declare(strict_types=1);
if (PHP_SAPI !== 'cli') { header('Content-Type: text/plain'); }
define('API_MODE', true);
require_once __DIR__ . '/db.php';

const PBKDF2_ITER = 30000;          // must be the same number as PBKDF2_ITER in src/util.js
const ROWS_PER_INSERT = 40;         // D1 allows ~100 KB per statement
const STATEMENTS_PER_FILE = 2500;

$out = __DIR__ . '/d1-import';
if (!is_dir($out) && !mkdir($out, 0775, true)) { fwrite(STDERR, "Cannot create $out\n"); exit(1); }
foreach (glob($out . '/*') ?: [] as $old) { if (is_file($old)) unlink($old); }

function q($v): string
{
    if ($v === null) return 'NULL';
    if (is_int($v) || is_float($v)) return rtrim(rtrim(sprintf('%.6F', $v), '0'), '.') ?: '0';
    return "'" . str_replace(["'", "\0"], ["''", ''], (string)$v) . "'";
}
function ts($s): int { $t = $s ? strtotime((string)$s) : 0; return $t ? (int)$t : 0; }

/** Writes INSERT statements for $rows (arrays of ready-made SQL values) into numbered files. */
class Writer
{
    private int $file = 0; private int $stmts = 0; private $fh = null; public array $files = [];
    public function __construct(private string $dir, private string $prefix) {}
    private function open(): void
    {
        if ($this->fh) fclose($this->fh);
        $name = sprintf('%s_%02d.sql', $this->prefix, ++$this->file);
        $this->fh = fopen($this->dir . '/' . $name, 'w'); $this->files[] = $name; $this->stmts = 0;
    }
    public function insert(string $table, string $cols, array $rows, string $verb = 'INSERT INTO'): void
    {
        foreach (array_chunk($rows, ROWS_PER_INSERT) as $chunk) {
            if (!$this->fh || $this->stmts >= STATEMENTS_PER_FILE) $this->open();
            fwrite($this->fh, "$verb $table ($cols) VALUES\n" . implode(",\n", $chunk) . ";\n"); $this->stmts++;
        }
    }
    public function raw(string $sql): void { if (!$this->fh) $this->open(); fwrite($this->fh, $sql . "\n"); }
    public function close(): void { if ($this->fh) fclose($this->fh); $this->fh = null; }
}
$files = [];
$say = function (string $m) { echo $m . "\n"; };

// ---------------------------------------------------------------- 01 users (+ new passwords)
$w = new Writer($out, '01_users'); $csv = fopen($out . '/new-passwords.csv', 'w'); fputcsv($csv, ['username', 'role', 'new_password']);
$rows = [];
foreach ($pdo->query('SELECT id, username, role, parent_id, balance, is_active, created_at FROM users ORDER BY id')->fetchAll() as $u) {
    $pw = substr(str_replace(['+', '/', '='], '', base64_encode(random_bytes(12))), 0, 10);
    $salt = bin2hex(random_bytes(16));
    $hash = hash_pbkdf2('sha256', $pw, $salt, PBKDF2_ITER, 64, false);
    fputcsv($csv, [$u['username'], $u['role'], $pw]);
    $rows[] = '(' . implode(',', [q((int)$u['id']), q($u['username']), q($salt), q($hash), q($u['role']), q($u['parent_id'] ? (int)$u['parent_id'] : null), q((float)$u['balance']), q((int)$u['is_active']), q(ts($u['created_at']) ?: time())]) . ')';
}
fclose($csv); $w->insert('users', 'id, username, pw_salt, pw_hash, role, parent_id, balance, is_active, created_at', $rows); $w->close();
$files = array_merge($files, $w->files); $say(count($rows) . ' users');

// ---------------------------------------------------------------- 02 ranges
$counts = [];
foreach ($pdo->query("SELECT range_id, COUNT(*) c FROM numbers WHERE status = 'available' AND agent_id IS NULL GROUP BY range_id")->fetchAll() as $r) $counts[(int)$r['range_id']] = (int)$r['c'];
$w = new Writer($out, '02_ranges'); $rows = [];
foreach ($pdo->query('SELECT id, range_name, operator, country, price_per_sms, lamix_id, requested_at FROM ranges ORDER BY id')->fetchAll() as $r) {
    $rows[] = '(' . implode(',', [q((int)$r['id']), q($r['range_name']), q((string)$r['country']), q((string)$r['operator']), q((float)$r['price_per_sms']), q($r['lamix_id'] !== null && $r['lamix_id'] !== '' ? (string)$r['lamix_id'] : null), q($r['requested_at'] ? ts($r['requested_at']) : null), q($counts[(int)$r['id']] ?? 0)]) . ')';
}
$w = new Writer($out, '02_ranges');
$w->insert('ranges', 'id, name, country, operator, price, lamix_id, requested_at, pool_avail', $rows); $w->close();
$files = array_merge($files, $w->files); $say(count($rows) . ' ranges');

// ---------------------------------------------------------------- 03 numbers
$w = new Writer($out, '03_numbers'); $rows = []; $n = 0; $last = 0;
do {
    $st = $pdo->prepare('SELECT id, range_id, phone_number, status, allocated_to, agent_id, sms_count, last_sms_at, lamix_ref FROM numbers WHERE id > ? ORDER BY id LIMIT 5000');
    $st->execute([$last]); $batch = $st->fetchAll();
    foreach ($batch as $r) {
        $last = (int)$r['id']; $n++;
        $rows[] = '(' . implode(',', [q($last), q((int)$r['range_id']), q((string)$r['phone_number']), q($r['status'] === 'allocated' ? 'allocated' : 'available'), q($r['allocated_to'] ? (int)$r['allocated_to'] : null), q($r['agent_id'] ? (int)$r['agent_id'] : null), q($r['lamix_ref'] !== null && $r['lamix_ref'] !== '' ? (string)$r['lamix_ref'] : null), q((int)$r['sms_count']), q($r['last_sms_at'] ? ts($r['last_sms_at']) : null)]) . ')';
    }
    if (count($rows) >= 4000 || (!$batch && $rows)) { $w->insert('numbers', 'id, range_id, phone, status, allocated_to, agent_id, lamix_ref, sms_count, last_sms_at', $rows); $rows = []; }
} while ($batch);
$w->close(); $files = array_merge($files, $w->files); $say($n . ' numbers');

// ---------------------------------------------------------------- 04 user_rates
$w = new Writer($out, '04_user_rates'); $rows = [];
foreach ($pdo->query('SELECT user_id, range_id, price FROM user_rates')->fetchAll() as $r) $rows[] = '(' . q((int)$r['user_id']) . ',' . q((int)$r['range_id']) . ',' . q((float)$r['price']) . ')';
$w->insert('user_rates', 'user_id, range_id, price', $rows); $w->close(); $files = array_merge($files, $w->files); $say(count($rows) . ' rates');

// ---------------------------------------------------------------- 05 sms (every database) + 06 daily
$w = new Writer($out, '05_sms'); $daily = []; $total = 0; $recent = [];
foreach (Sms::dbsAll() as $dbId => $db) {
    $last = 0; $rows = [];
    do {
        $st = $db->prepare('SELECT id, number_id, user_id, agent_id, range_id, phone_number, cli, sms_content, received_at, rate, agent_margin, external_id FROM sms_inbox WHERE id > ? ORDER BY id LIMIT 5000');
        $st->execute([$last]); $batch = $st->fetchAll();
        foreach ($batch as $r) {
            $last = (int)$r['id']; $t = ts($r['received_at']) ?: time(); $day = panel_date($t); $total++;
            $ext = ($r['external_id'] !== null && $r['external_id'] !== '') ? (string)$r['external_id'] : 'old_' . $dbId . '_' . $last;
            $rows[] = '(' . implode(',', [q($ext), q($r['number_id'] ? (int)$r['number_id'] : null), q((int)$r['user_id']), q((int)$r['agent_id']), q($r['range_id'] ? (int)$r['range_id'] : null), q((string)$r['phone_number']), q((string)($r['cli'] ?: '-')), q((string)$r['sms_content']), q($t), q($day), q((float)$r['rate']), q((float)$r['agent_margin'])]) . ')';
            $k = $day . '|' . (int)$r['user_id'];
            $daily[$k] = ($daily[$k] ?? [$day, (int)$r['user_id'], 0, 0.0, 0.0]);
            $daily[$k][2]++; $daily[$k][3] += (float)$r['rate']; $daily[$k][4] += (float)$r['agent_margin'];
            $recent[$t . '|' . $ext] = [$t, $ext];
        }
        if (count($rows) >= 4000 || (!$batch && $rows)) { $w->insert('sms', 'ext, number_id, user_id, agent_id, range_id, phone, cli, content, ts, day, rate, margin', $rows, 'INSERT OR IGNORE INTO'); $rows = []; }
    } while ($batch);
}
$w->close(); $files = array_merge($files, $w->files); $say($total . ' OTPs');
$w = new Writer($out, '06_daily'); $rows = [];
foreach ($daily as $d) $rows[] = '(' . q($d[0]) . ',' . q($d[1]) . ',' . q($d[2]) . ',' . q(round($d[3], 4)) . ',' . q(round($d[4], 4)) . ')';
$w->insert('daily', 'day, user_id, cnt, earn, margin', $rows); $w->close(); $files = array_merge($files, $w->files); $say(count($rows) . ' daily counters');

// ---------------------------------------------------------------- 07 CLI lookup
$w = new Writer($out, '07_cli'); $rows = [];
try {
    foreach ($pdo->query('SELECT cli, range_name, day, cnt, last_at, last_msg FROM lamix_cli')->fetchAll() as $r) {
        $rows[] = '(' . implode(',', [q((string)$r['cli']), q((string)$r['range_name']), q((string)$r['day']), q((int)$r['cnt']), q(ts($r['last_at'])), q((string)$r['last_msg'])]) . ')';
    }
} catch (Throwable $e) { /* old panel without CLI data */ }
$w->insert('lamix_cli', 'cli, range_name, day, cnt, last_at, last_msg', $rows, 'INSERT OR IGNORE INTO'); $w->close(); $files = array_merge($files, $w->files); $say(count($rows) . ' CLI rows');

// ---------------------------------------------------------------- 08 settings + "already seen" state (so the first fetch does not re-import old messages)
krsort($recent); $keys = []; foreach (array_slice($recent, 0, 400) as [$t, $ext]) $keys[$ext] = $t;
$w = new Writer($out, '08_settings');
$w->raw("INSERT INTO settings (k, v) VALUES ('panel_name', " . q((string)setting('panel_name', 'Ti Panel')) . "), ('day_start_hour', " . q((string)day_start_hour()) . "), ('tz_offset', '5'), ('default_range_price', " . q((string)setting('default_price', '0')) . ") ON CONFLICT(k) DO UPDATE SET v = excluded.v;");
$w->raw("INSERT INTO kv (k, v) VALUES ('seen', " . q(json_encode(['seeded' => 1, 'keys' => (object)$keys])) . ") ON CONFLICT(k) DO UPDATE SET v = excluded.v;");
$w->close(); $files = array_merge($files, $w->files);

// ---------------------------------------------------------------- runner scripts
$cmds = array_map(fn ($f) => "npx wrangler d1 execute sms-panel-db --remote --file=d1-import/$f", $files);
file_put_contents($out . '/import.sh', "#!/bin/sh\n# run from the Cloudflare project folder (the one that has wrangler.toml)\nset -e\n" . implode("\n", $cmds) . "\n");
file_put_contents($out . '/import.bat', "@echo off\r\nREM run from the Cloudflare project folder (the one that has wrangler.toml)\r\n" . implode("\r\n", array_map(fn ($c) => "call $c\r\nif errorlevel 1 exit /b 1", $cmds)) . "\r\n");
$say("\nDone. Files are in: $out");
$say('Passwords: ' . $out . '/new-passwords.csv  (give every user the new password, then delete this file)');
$say('Now copy the d1-import folder into the Cloudflare project and run import.bat (Windows) or sh import.sh.');
