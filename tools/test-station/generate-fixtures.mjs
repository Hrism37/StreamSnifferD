#!/usr/bin/env node
// 生成测试站媒体夹具（幂等：已存在则跳过；--force 重新生成）。需要系统 ffmpeg。
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const fixtures = join(here, 'fixtures');
const force = process.argv.includes('--force');

const KEY_URL_PUBLIC = '/keys/public';
const KEY_URL_ROT1 = '/keys/rotation/1';
const KEY_URL_ROT2 = '/keys/rotation/2';
const ROT_IV1 = '0a0b0c0d0e0f1011121314151617181f';
const ROT_IV2 = '1a1b1c1d1e1f2021222324252627282f';

function ensureDir(path) {
  mkdirSync(path, { recursive: true });
}

function run(cmd, args) {
  execFileSync(cmd, args, { stdio: 'inherit' });
}

function ffmpegArgsSource(out, { size, duration = 4 }) {
  return [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=30:duration=${duration}`,
    '-f', 'lavfi', '-i', `sine=frequency=440:duration=${duration}`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '30', '-keyint_min', '30', '-sc_threshold', '0',
    '-c:a', 'aac', '-b:a', '64k',
    out,
  ];
}

function hlsArgs({ dir, keyInfoFile, fmp4, hlsTime = 2 }) {
  ensureDir(dir);
  const args = [];
  if (fmp4) args.push('-hls_segment_type', 'fmp4', '-hls_fmp4_init_filename', 'init.mp4');
  args.push('-f', 'hls', '-hls_time', String(hlsTime), '-hls_playlist_type', 'vod');
  if (keyInfoFile) args.push('-hls_key_info_file', keyInfoFile);
  args.push(
    '-hls_segment_filename',
    join(dir, fmp4 ? 'seg%03d.m4s' : 'seg%03d.ts'),
    join(dir, 'index.m3u8'),
  );
  return args;
}

function writeKeyInfo(path, uri, keyPath, iv) {
  const lines = [uri, keyPath];
  if (iv) lines.push(iv);
  writeFileSync(path, lines.join('\n') + '\n', 'utf8');
}

function readOrCreateKey(path) {
  if (!existsSync(path) || force) {
    ensureDir(dirname(path));
    writeFileSync(path, randomBytes(16));
  }
  return readFileSync(path);
}

function main() {
  if (force && existsSync(fixtures)) rmSync(fixtures, { recursive: true, force: true });
  ensureDir(fixtures);
  const keysDir = join(fixtures, 'keys');
  const tmpDir = join(fixtures, '.work');
  ensureDir(keysDir);
  ensureDir(tmpDir);

  const keys = {
    public: readOrCreateKey(join(keysDir, 'public.key')),
    rotation1: readOrCreateKey(join(keysDir, 'rotation1.key')),
    rotation2: readOrCreateKey(join(keysDir, 'rotation2.key')),
  };
  writeFileSync(join(keysDir, 'public.key.b64'), keys.public.toString('base64') + '\n');
  writeFileSync(join(keysDir, 'public.key.hex'), keys.public.toString('hex') + '\n');
  writeFileSync(
    join(fixtures, 'meta.json'),
    JSON.stringify(
      {
        keys: {
          public: keys.public.toString('hex'),
          rotation1: keys.rotation1.toString('hex'),
          rotation2: keys.rotation2.toString('hex'),
        },
        note: '测试专用随机密钥，仅用于本地测试站；不含用户数据。',
      },
      null,
      2,
    ),
  );

  // 中间源文件：编码一次，后续 plain / enc / iv 用 -c copy 切分，保证明文分片一致
  const sourcePath = join(tmpDir, 'source-360.mp4');
  if (force || !existsSync(sourcePath)) run('ffmpeg', ffmpegArgsSource(sourcePath, { size: '640x360' }));

  const keyInfoPublic = join(tmpDir, 'keyinfo-public.txt');
  writeKeyInfo(keyInfoPublic, KEY_URL_PUBLIC, join(keysDir, 'public.key'));

  // plain 与 enc 均由同一 source -c copy 切分
  const plainDir = join(fixtures, 'plain');
  if (force || !existsSync(join(plainDir, 'index.m3u8'))) {
    run('ffmpeg', ['-y', '-v', 'error', '-i', sourcePath, '-c', 'copy', ...hlsArgs({ dir: plainDir })]);
  }
  const encDir = join(fixtures, 'enc');
  if (force || !existsSync(join(encDir, 'index.m3u8'))) {
    run('ffmpeg', ['-y', '-v', 'error', '-i', sourcePath, '-c', 'copy', ...hlsArgs({ dir: encDir, keyInfoFile: keyInfoPublic })]);
  }
  // v480 = enc 的副本（用于 master 变体，避免重复编码）
  const v480Dir = join(fixtures, 'v480');
  if (force || !existsSync(join(v480Dir, 'index.m3u8'))) {
    if (existsSync(v480Dir)) rmSync(v480Dir, { recursive: true, force: true });
    run('cp', ['-r', encDir, v480Dir]);
  }

  // 720p 变体（独立编码）
  const v720Dir = join(fixtures, 'v720');
  if (force || !existsSync(join(v720Dir, 'index.m3u8'))) {
    const src720 = join(tmpDir, 'source-720.mp4');
    if (force || !existsSync(src720)) run('ffmpeg', ffmpegArgsSource(src720, { size: '1280x720' }));
    run('ffmpeg', ['-y', '-v', 'error', '-i', src720, '-c', 'copy', ...hlsArgs({ dir: v720Dir, keyInfoFile: keyInfoPublic })]);
  }

  // 显式 IV 变体（小块，独立编码）
  const ivDir = join(fixtures, 'iv');
  if (force || !existsSync(join(ivDir, 'index.m3u8'))) {
    const srcSmall = join(tmpDir, 'source-180.mp4');
    if (force || !existsSync(srcSmall)) run('ffmpeg', ffmpegArgsSource(srcSmall, { size: '320x180' }));
    const keyInfoIv = join(tmpDir, 'keyinfo-iv.txt');
    writeKeyInfo(keyInfoIv, KEY_URL_PUBLIC, join(keysDir, 'public.key'), ROT_IV1);
    run('ffmpeg', ['-y', '-v', 'error', '-i', srcSmall, '-c', 'copy', ...hlsArgs({ dir: ivDir, keyInfoFile: keyInfoIv })]);
  }

  // fMP4 变体（ffmpeg 6.1 的 HLS 封装器不支持加密 fMP4，故此处生成明文 fMP4）
  const fmp4Dir = join(fixtures, 'fmp4');
  if (force || !existsSync(join(fmp4Dir, 'index.m3u8'))) {
    const srcSmall = join(tmpDir, 'source-180.mp4');
    if (force || !existsSync(srcSmall)) run('ffmpeg', ffmpegArgsSource(srcSmall, { size: '320x180' }));
    run('ffmpeg', [
      '-y', '-v', 'error', '-i', srcSmall, '-c', 'copy',
      ...hlsArgs({ dir: fmp4Dir, fmp4: true }),
    ]);
  }

  // 轮换：两把不同 key，各 2 片（显式 IV 不同），合并为一个 4 片的播放列表
  const rotDir = join(fixtures, 'rotation');
  if (force || !existsSync(join(rotDir, 'index.m3u8'))) {
    ensureDir(rotDir);
    const srcSmall = join(tmpDir, 'source-180.mp4');
    if (force || !existsSync(srcSmall)) run('ffmpeg', ffmpegArgsSource(srcSmall, { size: '320x180' }));
    const rot1Dir = join(tmpDir, 'rot1');
    const rot2Dir = join(tmpDir, 'rot2');
    const keyInfo1 = join(tmpDir, 'keyinfo-rot1.txt');
    const keyInfo2 = join(tmpDir, 'keyinfo-rot2.txt');
    writeKeyInfo(keyInfo1, KEY_URL_ROT1, join(keysDir, 'rotation1.key'), ROT_IV1);
    writeKeyInfo(keyInfo2, KEY_URL_ROT2, join(keysDir, 'rotation2.key'), ROT_IV2);
    run('ffmpeg', ['-y', '-v', 'error', '-i', srcSmall, '-c', 'copy', ...hlsArgs({ dir: rot1Dir, keyInfoFile: keyInfo1 })]);
    run('ffmpeg', ['-y', '-v', 'error', '-i', srcSmall, '-c', 'copy', ...hlsArgs({ dir: rot2Dir, keyInfoFile: keyInfo2 })]);
    copyFileSync(join(rot1Dir, 'seg000.ts'), join(rotDir, 'rot000.ts'));
    copyFileSync(join(rot1Dir, 'seg001.ts'), join(rotDir, 'rot001.ts'));
    copyFileSync(join(rot2Dir, 'seg000.ts'), join(rotDir, 'rot002.ts'));
    copyFileSync(join(rot2Dir, 'seg001.ts'), join(rotDir, 'rot003.ts'));
    writeFileSync(
      join(rotDir, 'index.m3u8'),
      [
        '#EXTM3U',
        '#EXT-X-VERSION:3',
        '#EXT-X-TARGETDURATION:2',
        '#EXT-X-MEDIA-SEQUENCE:0',
        '#EXT-X-PLAYLIST-TYPE:VOD',
        `#EXT-X-KEY:METHOD=AES-128,URI="${KEY_URL_ROT1}",IV=0x${ROT_IV1}`,
        '#EXTINF:2.000000,',
        'rot000.ts',
        '#EXTINF:2.000000,',
        'rot001.ts',
        `#EXT-X-KEY:METHOD=AES-128,URI="${KEY_URL_ROT2}",IV=0x${ROT_IV2}`,
        '#EXTINF:2.000000,',
        'rot002.ts',
        '#EXTINF:2.000000,',
        'rot003.ts',
        '#EXT-X-ENDLIST',
      ].join('\n') + '\n',
      'utf8',
    );
  }

  // 独立音轨
  const audioDir = join(fixtures, 'audio');
  if (force || !existsSync(join(audioDir, 'index.m3u8'))) {
    ensureDir(audioDir);
    run('ffmpeg', [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'sine=frequency=523:duration=4',
      '-c:a', 'aac', '-b:a', '64k',
      '-f', 'hls', '-hls_time', '2', '-hls_playlist_type', 'vod',
      '-hls_key_info_file', keyInfoPublic,
      '-hls_segment_filename', join(audioDir, 'seg%03d.ts'),
      join(audioDir, 'index.m3u8'),
    ]);
  }

  // 字幕（WebVTT）
  const subsDir = join(fixtures, 'subs');
  if (force || !existsSync(join(subsDir, 'index.m3u8'))) {
    ensureDir(subsDir);
    writeFileSync(join(subsDir, 'seg000.vtt'), 'WEBVTT\n\n00:00:00.000 --> 00:00:04.000\nStreamSnifferD test subtitle\n', 'utf8');
    writeFileSync(
      join(subsDir, 'index.m3u8'),
      [
        '#EXTM3U',
        '#EXT-X-VERSION:3',
        '#EXT-X-TARGETDURATION:4',
        '#EXT-X-MEDIA-SEQUENCE:0',
        '#EXT-X-PLAYLIST-TYPE:VOD',
        '#EXTINF:4.000000,',
        'seg000.vtt',
        '#EXT-X-ENDLIST',
      ].join('\n') + '\n',
      'utf8',
    );
  }

  // BYTERANGE：把 plain 的两个 ts 拼成一个文件，用 EXT-X-BYTERANGE 引用
  const byrangeDir = join(fixtures, 'byrange');
  if (force || !existsSync(join(byrangeDir, 'index.m3u8'))) {
    ensureDir(byrangeDir);
    const seg0 = readFileSync(join(plainDir, 'seg000.ts'));
    const seg1 = readFileSync(join(plainDir, 'seg001.ts'));
    writeFileSync(join(byrangeDir, 'range.ts'), Buffer.concat([seg0, seg1]));
    writeFileSync(
      join(byrangeDir, 'index.m3u8'),
      [
        '#EXTM3U',
        '#EXT-X-VERSION:4',
        '#EXT-X-TARGETDURATION:2',
        '#EXT-X-MEDIA-SEQUENCE:0',
        '#EXT-X-PLAYLIST-TYPE:VOD',
        '#EXTINF:2.000000,',
        `#EXT-X-BYTERANGE:${seg0.length}@0`,
        'range.ts',
        '#EXTINF:2.000000,',
        `#EXT-X-BYTERANGE:${seg1.length}@${seg0.length}`,
        'range.ts',
        '#EXT-X-ENDLIST',
      ].join('\n') + '\n',
      'utf8',
    );
  }

  // 直播（无 ENDLIST，静态 4 片；下载引擎当前应拒绝）
  const liveDir = join(fixtures, 'live');
  if (force || !existsSync(join(liveDir, 'index.m3u8'))) {
    ensureDir(liveDir);
    writeFileSync(
      join(liveDir, 'index.m3u8'),
      [
        '#EXTM3U',
        '#EXT-X-VERSION:3',
        '#EXT-X-TARGETDURATION:2',
        '#EXT-X-MEDIA-SEQUENCE:0',
        '#EXTINF:2.000000,',
        '../plain/seg000.ts',
        '#EXTINF:2.000000,',
        '../plain/seg001.ts',
      ].join('\n') + '\n',
      'utf8',
    );
  }

  // Master（多码率 + 独立音轨 + 字幕）
  const masterDir = join(fixtures, 'master');
  if (force || !existsSync(join(masterDir, 'index.m3u8'))) {
    ensureDir(masterDir);
    writeFileSync(
      join(masterDir, 'index.m3u8'),
      [
        '#EXTM3U',
        '#EXT-X-VERSION:3',
        '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aac",NAME="English",DEFAULT=YES,AUTOSELECT=YES,URI="../audio/index.m3u8"',
        '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="English",DEFAULT=YES,AUTOSELECT=YES,FORCED=NO,URI="../subs/index.m3u8"',
        '#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=1280x720,CODECS="avc1.64001f,mp4a.40.2",AUDIO="aac",SUBTITLES="subs"',
        '../v720/index.m3u8',
        '#EXT-X-STREAM-INF:BANDWIDTH=500000,RESOLUTION=640x360,CODECS="avc1.64001e,mp4a.40.2",AUDIO="aac",SUBTITLES="subs"',
        '../v480/index.m3u8',
        '#EXT-X-ENDLIST',
      ].join('\n') + '\n',
      'utf8',
    );
  }

  // DRM 标记 playlists
  const drmDir = join(fixtures, 'drm');
  if (force || !existsSync(join(drmDir, 'sample-aes.m3u8'))) {
    ensureDir(drmDir);
    writeFileSync(
      join(drmDir, 'sample-aes.m3u8'),
      [
        '#EXTM3U',
        '#EXT-X-VERSION:5',
        '#EXT-X-TARGETDURATION:2',
        '#EXT-X-MEDIA-SEQUENCE:0',
        '#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://dummy",KEYFORMAT="com.apple.streamingkeydelivery",KEYFORMATVERSIONS="1"',
        '#EXTINF:2.0,',
        'seg000.ts',
        '#EXT-X-ENDLIST',
      ].join('\n') + '\n',
      'utf8',
    );
    writeFileSync(
      join(drmDir, 'mpd'),
      '<?xml version="1.0" encoding="UTF-8"?>\n<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static">\n  <ContentProtection schemeIdUri="urn:mpeg:dash:mp4protection:2011" value="cenc"/>\n</MPD>\n',
      'utf8',
    );
  }

  // 清理中间目录（保留 meta 与 keys）
  rmSync(tmpDir, { recursive: true, force: true });

  const plainHash = createHash('sha256')
    .update(readFileSync(join(plainDir, 'seg000.ts')))
    .update(readFileSync(join(plainDir, 'seg001.ts')))
    .digest('hex');
  console.log(`fixtures ready: ${fixtures}`);
  console.log(`plain concat sha256 = ${plainHash}`);
}

main();
