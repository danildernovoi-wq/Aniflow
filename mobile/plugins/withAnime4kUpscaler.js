const fs = require('fs');
const path = require('path');
const {
  withAppBuildGradle,
  withMainApplication,
  withDangerousMod,
} = require('@expo/config-plugins');

const MEDIA3_VERSION = '1.9.1';
const MEDIA3_DEPS = [
  { key: 'androidx.media3:media3-effect:', line: `implementation("androidx.media3:media3-effect:${MEDIA3_VERSION}")` },
  { key: 'androidx.media3:media3-exoplayer:', line: `implementation("androidx.media3:media3-exoplayer:${MEDIA3_VERSION}")` },
];
const PACKAGE_IMPORT = 'import com.aniflow.player.upscaler.Anime4kPackage';
const PACKAGE_ADD = 'add(Anime4kPackage())';

function addGradleDependency(contents) {
  const missing = MEDIA3_DEPS.filter((d) => !contents.includes(d.key)).map((d) => `    ${d.line}`);
  if (missing.length === 0) {
    return contents;
  }
  const block = missing.join('\n');
  const match = contents.match(/dependencies\s*\{/);
  if (!match) {
    return `${contents}\ndependencies {\n${block}\n}\n`;
  }
  const idx = match.index + match[0].length;
  return `${contents.slice(0, idx)}\n${block}${contents.slice(idx)}`;
}

function registerPackageInMainApplication(contents) {
  let out = contents;
  if (!out.includes(PACKAGE_IMPORT)) {
    const pkgLine = out.match(/^package\s+[^\r\n]+/m);
    if (pkgLine) {
      const insertAt = pkgLine.index + pkgLine[0].length;
      out = `${out.slice(0, insertAt)}\n\n${PACKAGE_IMPORT}${out.slice(insertAt)}`;
    } else {
      out = `${PACKAGE_IMPORT}\n${out}`;
    }
  }
  if (!out.includes('Anime4kPackage()')) {
    if (out.includes('PackageList(this).packages.apply {')) {
      out = out.replace(
        'PackageList(this).packages.apply {',
        `PackageList(this).packages.apply {\n              ${PACKAGE_ADD}`
      );
    } else if (out.includes('PackageList(this).packages')) {
      out = out.replace(
        'PackageList(this).packages',
        `PackageList(this).packages.apply { ${PACKAGE_ADD} }`
      );
    }
  }
  return out;
}

function copyDirFiles(srcDir, dstDir) {
  if (!fs.existsSync(srcDir)) {
    throw new Error(`[withAnime4kUpscaler] Missing directory: ${srcDir}`);
  }
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir)) {
    const srcPath = path.join(srcDir, entry);
    const dstPath = path.join(dstDir, entry);
    if (fs.statSync(srcPath).isFile()) {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

module.exports = function withAnime4kUpscaler(config) {
  config = withAppBuildGradle(config, (mod) => {
    mod.modResults.contents = addGradleDependency(mod.modResults.contents);
    return mod;
  });

  config = withMainApplication(config, (mod) => {
    mod.modResults.contents = registerPackageInMainApplication(mod.modResults.contents);
    return mod;
  });

  config = withDangerousMod(config, [
    'android',
    async (mod) => {
      const projectRoot = mod.modRequest.projectRoot;
      const androidRoot = mod.modRequest.platformProjectRoot;

      const kotlinSrc = path.join(projectRoot, 'native', 'anime4k', 'kotlin');
      const kotlinDst = path.join(
        androidRoot,
        'app',
        'src',
        'main',
        'java',
        'com',
        'aniflow',
        'player',
        'upscaler'
      );
      copyDirFiles(kotlinSrc, kotlinDst);

      const shaderSrc = path.join(projectRoot, 'native', 'anime4k', 'shaders');
      const shaderDst = path.join(
        androidRoot,
        'app',
        'src',
        'main',
        'assets',
        'shaders',
        'anime4k'
      );
      copyDirFiles(shaderSrc, shaderDst);

      return mod;
    },
  ]);

  return config;
};
