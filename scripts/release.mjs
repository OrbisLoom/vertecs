#!/usr/bin/env node
/**
 * One-command release helper for @orbisloom/vertecs.
 *
 * Default mode (GitHub Trusted Publishing / OIDC — zero npm login / zero tokens):
 *   1. Verifies clean git working tree
 *   2. Runs `npm run check`, `npm run build`, and headless `dist/core.js` smoke test
 *   3. Bumps version (`package.json`), commits `chore(release): v<ver>`, creates tag `v<ver>`
 *   4. Pushes `main --follow-tags` -> triggers `.github/workflows/publish.yml` (OIDC + Provenance)
 *
 * Usage (from repo root OR inside vertecs/):
 *   npm run vertecs:release              # bump patch (0.2.0 -> 0.2.1) & trigger OIDC publish
 *   npm run vertecs:release:minor        # bump minor (0.1.0 -> 0.2.0) & trigger OIDC publish
 *   npm run vertecs:release:major        # bump major (0.2.0 -> 1.0.0) & trigger OIDC publish
 *   npm run vertecs:release -- 0.2.0     # explicit version
 *   npm run vertecs:release:dry          # verify check + build + pack without changing version or pushing
 *
 * Flags:
 *   --local          Publish directly from local machine via `npm publish` instead of GitHub OIDC
 *   --otp=123456     Optional: pass 6-digit OTP when using `--local`
 *   --dry-run        Run checks, build & npm pack --dry-run only
 *   --no-push        Commit & tag locally without pushing to origin
 *   --no-tag         Do not create git tag v<version>
 *   --allow-dirty    Allow running with uncommitted git changes
 */

import fs from 'node:fs';
import path from 'node:path';
import { execSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REGISTRY = 'https://registry.npmjs.org/';
const PKG_PATH = path.join(ROOT, 'package.json');

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith('--') && !a.includes('=')));
const dryRun = flags.has('--dry-run');
const localPublish = flags.has('--local');
const noPush = flags.has('--no-push');
const noTag = flags.has('--no-tag');
const allowDirty = flags.has('--allow-dirty');

const otpFlag = args.find((a) => a.startsWith('--otp='));
const cliOtp = otpFlag ? otpFlag.slice('--otp='.length).trim() : '';

const bumpArg = args.find((a) => !a.startsWith('--')) || 'patch';
const validBumps = new Set(['patch', 'minor', 'major', 'prepatch', 'preminor', 'premajor', 'prerelease']);
const semverRe = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
if (!validBumps.has(bumpArg) && !semverRe.test(bumpArg)) {
  console.error(`\n[release] 无效的版本参数: "${bumpArg}"`);
  console.error('支持: patch | minor | major | prerelease | 具体版本号 (例如 0.2.0)\n');
  process.exit(1);
}

function run(cmd, opts = {}) {
  console.log(`\n> ${cmd}`);
  execSync(cmd, { cwd: ROOT, stdio: 'inherit', ...opts });
}

function capture(cmd) {
  return execSync(cmd, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function readPkg() {
  return JSON.parse(fs.readFileSync(PKG_PATH, 'utf8'));
}

function main() {
  const pkgBefore = readPkg();
  const modeLabel = dryRun ? 'DRY-RUN' : localPublish ? 'LOCAL-NPM' : 'GITHUB-OIDC';
  console.log(`\n=== OrbisLoom Release: ${pkgBefore.name}@${pkgBefore.version} (${bumpArg}, ${modeLabel}) ===`);

  // 1. Ensure clean working tree
  if (!dryRun && !allowDirty) {
    const status = capture('git status --porcelain');
    if (status) {
      console.error('\n[release] vertecs 工作区有未提交的改动，请先 commit 或传入 --allow-dirty：\n');
      console.error(status);
      process.exit(1);
    }
  }

  // 2. Verify npm login ONLY when explicitly using --local publish
  if (!dryRun && localPublish) {
    try {
      const user = capture(`npm whoami --registry=${REGISTRY}`);
      console.log(`\n[release] npm 官方源已登录: ${user}`);
    } catch {
      console.error(`\n[release] 尚未登录 npm 官方源，请先执行:\n  npm login --registry=${REGISTRY}\n`);
      process.exit(1);
    }
  }

  // 3. Full quality gate BEFORE bumping version or pushing
  run('npm run check');
  run('npm run build');
  run(
    `node -e "import('./dist/core.js').then(m => { const g = m.createGame(); if (!m.S || !g.world) process.exit(1); console.log('dist/core.js smoke OK:', Object.keys(m).length, 'exports'); })"`
  );

  if (dryRun) {
    run('npm pack --dry-run');
    console.log('\n[release] DRY-RUN 全部通过，未修改版本号或推送。\n');
    return;
  }

  // 4. Bump version (with automatic rollback on failure or Ctrl+C)
  const pkgRawBackup = fs.readFileSync(PKG_PATH, 'utf8');
  const lockPath = path.join(ROOT, 'package-lock.json');
  const lockRawBackup = fs.existsSync(lockPath) ? fs.readFileSync(lockPath, 'utf8') : null;

  let committed = false;
  const rollbackVersion = () => {
    if (committed) return;
    fs.writeFileSync(PKG_PATH, pkgRawBackup, 'utf8');
    if (lockRawBackup !== null) fs.writeFileSync(lockPath, lockRawBackup, 'utf8');
  };

  process.on('SIGINT', () => {
    rollbackVersion();
    console.error('\n[release] 已中断并回滚 package.json 版本号。\n');
    process.exit(130);
  });

  try {
    run(`npm version ${bumpArg} --no-git-tag-version`);
    const newVersion = readPkg().version;
    console.log(`\n[release] 版本已更新: ${pkgBefore.version} -> ${newVersion}`);

    // 5. Optional local npm publish (--local only)
    if (localPublish) {
      const pubArgs = [
        'publish',
        '--ignore-scripts',
        '--access',
        'public',
        `--registry=${REGISTRY}`,
      ];
      if (cliOtp) pubArgs.push(`--otp=${cliOtp}`);

      console.log(`\n> npm ${pubArgs.map((a) => (a.startsWith('--otp=') ? '--otp=******' : a)).join(' ')}`);
      const res = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', pubArgs, {
        cwd: ROOT,
        stdio: 'inherit',
        shell: process.platform === 'win32',
      });

      if (res.status !== 0) {
        rollbackVersion();
        console.error('\n[release] npm publish 未完成，已自动回滚 package.json 版本号。\n');
        process.exit(res.status ?? 1);
      }
    }

    // 6. Commit, tag & push to GitHub (triggers OIDC Trusted Publishing on `v*` tag!)
    const filesToAdd = ['package.json'];
    if (fs.existsSync(lockPath)) {
      const tracked = spawnSync('git', ['ls-files', '--error-unmatch', 'package-lock.json'], {
        cwd: ROOT,
        stdio: 'ignore',
      });
      if (tracked.status === 0) filesToAdd.push('package-lock.json');
    }

    run(`git add ${filesToAdd.join(' ')}`);
    run(`git commit -m "chore(release): v${newVersion}"`);
    committed = true;

    if (!noTag) {
      run(`git tag -a v${newVersion} -m "v${newVersion}"`);
    }
    if (!noPush) {
      run(noTag ? 'git push origin main' : 'git push origin main --follow-tags');
    }

    if (localPublish) {
      console.log(`\n🎉 本地发布成功: ${pkgBefore.name}@${newVersion}`);
    } else {
      console.log(`\n🚀 已推送 v${newVersion} 标签，GitHub Actions (OIDC Trusted Publishing) 正在自动发布到 npm！`);
      console.log('   Actions: https://github.com/OrbisLoom/vertecs/actions/workflows/publish.yml');
    }
    console.log(`   npm:     https://www.npmjs.com/package/${pkgBefore.name}`);
    console.log(`   GitHub:  https://github.com/OrbisLoom/vertecs${noTag ? '' : `/releases/tag/v${newVersion}`}\n`);
  } catch (err) {
    rollbackVersion();
    console.error('\n[release] 发生异常，已回滚 package.json 版本号:', err?.message || err);
    process.exit(1);
  }
}

main();
