#!/usr/bin/env node
/**
 * Interactive one-command release helper for @orbisloom/vertecs.
 *
 * Usage:
 *   npm run release              # bump patch (0.1.0 -> 0.1.1), check, build, prompt OTP, publish, git tag & push
 *   npm run release:patch        # bump patch
 *   npm run release:minor        # bump minor (0.1.0 -> 0.2.0)
 *   npm run release:major        # bump major (0.1.0 -> 1.0.0)
 *   npm run release -- 0.2.0     # explicit version
 *   npm run release:dry          # verify check + build + pack without changing version or publishing
 *
 * Flags:
 *   --otp=123456     Provide 6-digit 2FA OTP non-interactively
 *   --dry-run        Run checks, build & npm pack --dry-run only
 *   --no-push        Commit & tag locally without pushing to origin
 *   --no-tag         Do not create git tag v<version>
 *   --allow-dirty    Allow running with uncommitted git changes
 */

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { execSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REGISTRY = 'https://registry.npmjs.org/';
const PKG_PATH = path.join(ROOT, 'package.json');

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith('--') && !a.includes('=')));
const dryRun = flags.has('--dry-run');
const noPush = flags.has('--no-push');
const noTag = flags.has('--no-tag');
const allowDirty = flags.has('--allow-dirty');

const otpFlag = args.find((a) => a.startsWith('--otp='));
let cliOtp = otpFlag ? otpFlag.slice('--otp='.length).trim() : '';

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

function ask(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.question(question, (ans) => {
      rl.close();
      resolve(ans.trim());
    });
  });
}

function readPkg() {
  return JSON.parse(fs.readFileSync(PKG_PATH, 'utf8'));
}

async function main() {
  const pkgBefore = readPkg();
  console.log(`\n=== OrbisLoom Release: ${pkgBefore.name}@${pkgBefore.version} (${bumpArg}${dryRun ? ', DRY-RUN' : ''}) ===`);

  // 1. Ensure clean working tree
  if (!dryRun && !allowDirty) {
    const status = capture('git status --porcelain');
    if (status) {
      console.error('\n[release] 工作区有未提交的改动，请先 commit 或传入 --allow-dirty：\n');
      console.error(status);
      process.exit(1);
    }
  }

  // 2. Verify official npm registry login
  if (!dryRun) {
    try {
      const user = capture(`npm whoami --registry=${REGISTRY}`);
      console.log(`\n[release] npm 官方源已登录: ${user}`);
    } catch {
      console.error(`\n[release] 尚未登录 npm 官方源，请先执行:\n  npm login --registry=${REGISTRY}\n`);
      process.exit(1);
    }
  }

  // 3. Full quality gate BEFORE bumping version or asking for OTP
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

  // 4. Bump package.json version (no git tag yet; we only commit/tag after npm publish succeeds)
  const pkgRawBackup = fs.readFileSync(PKG_PATH, 'utf8');
  const lockPath = path.join(ROOT, 'package-lock.json');
  const lockRawBackup = fs.existsSync(lockPath) ? fs.readFileSync(lockPath, 'utf8') : null;

  const rollbackVersion = () => {
    fs.writeFileSync(PKG_PATH, pkgRawBackup, 'utf8');
    if (lockRawBackup !== null) fs.writeFileSync(lockPath, lockRawBackup, 'utf8');
  };

  let newVersion = '';
  try {
    run(`npm version ${bumpArg} --no-git-tag-version`);
    newVersion = readPkg().version;
    console.log(`\n[release] 版本已更新: ${pkgBefore.version} -> ${newVersion}`);

    // 5. Publish to official npm registry (--ignore-scripts since check+build just passed; keeps 30s OTP fresh!)
    let published = false;
    let otp = cliOtp;
    for (let attempt = 1; attempt <= 3; attempt++) {
      if (!otp) {
        otp = await ask(
          `\n请输入 Google Authenticator 6 位 OTP 验证码以发布 ${pkgBefore.name}@${newVersion}\n` +
            `(输入 q 取消并回滚版本号，直接回车则不带 --otp 尝试发布): `
        );
        if (otp.toLowerCase() === 'q') {
          rollbackVersion();
          console.log('\n[release] 已取消发布并回滚版本号。\n');
          return;
        }
      }

      const pubArgs = [
        'publish',
        '--ignore-scripts',
        '--access',
        'public',
        `--registry=${REGISTRY}`,
      ];
      if (otp) pubArgs.push(`--otp=${otp}`);

      console.log(`\n> npm ${pubArgs.map((a) => (a.startsWith('--otp=') ? '--otp=******' : a)).join(' ')}`);
      const res = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', pubArgs, {
        cwd: ROOT,
        stdio: 'inherit',
        shell: process.platform === 'win32',
      });

      if (res.status === 0) {
        published = true;
        break;
      }

      console.warn(`\n[release] 第 ${attempt} 次发布失败（可能是 OTP 过期或输错）。`);
      otp = '';
      if (attempt < 3) {
        const retry = await ask('是否重新输入新 OTP 再试一次？(Y/n): ');
        if (retry.toLowerCase() === 'n') break;
      }
    }

    if (!published) {
      rollbackVersion();
      console.error('\n[release] 发布未完成，已自动回滚 package.json 版本号。\n');
      process.exit(1);
    }

    // 6. Commit, tag & push to GitHub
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
    if (!noTag) {
      run(`git tag -a v${newVersion} -m "v${newVersion}"`);
    }
    if (!noPush) {
      run(noTag ? 'git push origin main' : 'git push origin main --follow-tags');
    }

    console.log(`\n🎉 发布成功: ${pkgBefore.name}@${newVersion}`);
    console.log(`   npm:    https://www.npmjs.com/package/${pkgBefore.name}`);
    console.log(`   GitHub: https://github.com/OrbisLoom/vertecs${noTag ? '' : `/releases/tag/v${newVersion}`}\n`);
  } catch (err) {
    rollbackVersion();
    console.error('\n[release] 发生异常，已回滚 package.json 版本号:', err?.message || err);
    process.exit(1);
  }
}

main();
