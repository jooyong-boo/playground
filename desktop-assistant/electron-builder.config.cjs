// 배포 설정. 서명 자격증명은 CI 비밀값(환경변수)으로만 받는다. 없으면 서명 없이 만들고 게시하지 않는다.
// macOS: Developer ID 인증서(CSC_LINK·CSC_KEY_PASSWORD) + 공증(APPLE_API_KEY·APPLE_API_KEY_ID·APPLE_API_ISSUER)
// Windows: Azure Artifact Signing(AZURE_TENANT_ID·AZURE_CLIENT_ID·AZURE_CLIENT_SECRET + 아래 이름 셋) 이 있으면 그것,
//          아니면 코드 서명 인증서(WIN_CSC_LINK·WIN_CSC_KEY_PASSWORD) 로 signtool 서명.
const env = process.env;
const azure = env.AZURE_TENANT_ID && env.AZURE_SIGN_ENDPOINT && env.AZURE_SIGN_ACCOUNT && env.AZURE_SIGN_PROFILE;
const hasMacCert = Boolean(env.CSC_LINK);
const canNotarize = Boolean(env.APPLE_API_KEY && env.APPLE_API_KEY_ID && env.APPLE_API_ISSUER);

/** @type {import('electron-builder').Configuration} */
module.exports = {
  appId: 'io.github.jooyongboo.desktop-assistant',
  // 실행 파일·데이터 폴더 이름은 영문으로 둔다. 한글 이름으로 묶으면 macOS 에서 시작 직후 SIGTRAP 으로 멈췄다(2026-12-06 실측, Electron 45.6.1).
  // 사람에게 보이는 이름만 '개발 비서'로 한다.
  productName: 'DevAssistant',
  artifactName: 'desktop-assistant-${version}-${os}-${arch}.${ext}',
  directories: { output: 'release', buildResources: 'build' },
  files: ['dist/**/*', 'examples/**/*', 'package.json'],
  asarUnpack: ['dist/toolHost.mjs', 'examples/**', 'node_modules/npm/**', 'node_modules/@napi-rs/**'],
  mac: {
    target: [
      { target: 'dmg', arch: ['arm64', 'x64'] },
      { target: 'zip', arch: ['arm64', 'x64'] }, // 자동 업데이트는 zip 으로 받는다
    ],
    category: 'public.app-category.productivity',
    extendInfo: { CFBundleDisplayName: '개발 비서' },
    hardenedRuntime: true,
    entitlements: 'build/entitlements.mac.plist',
    entitlementsInherit: 'build/entitlements.mac.plist',
    identity: hasMacCert ? undefined : null,
    notarize: canNotarize,
  },
  win: {
    target: [{ target: 'nsis', arch: ['x64', 'arm64'] }],
    azureSignOptions: azure
      ? { endpoint: env.AZURE_SIGN_ENDPOINT, codeSigningAccountName: env.AZURE_SIGN_ACCOUNT, certificateProfileName: env.AZURE_SIGN_PROFILE, publisherName: env.AZURE_SIGN_PUBLISHER }
      : undefined,
    verifyUpdateCodeSignature: Boolean(azure || env.WIN_CSC_LINK),
  },
  nsis: { oneClick: true, perMachine: false, deleteAppDataOnUninstall: false, shortcutName: '개발 비서', uninstallDisplayName: '개발 비서' },
  publish: { provider: 'github', owner: 'jooyong-boo', repo: 'playground', tagNamePrefix: 'desktop-assistant-v', releaseType: 'draft' },
};
