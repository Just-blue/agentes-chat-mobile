# GitHub Android 发布与应用内更新

## 目标

使用 GitHub Actions 构建 Android APK，并将版本资产发布到 GitHub Releases。agentes.chat 服务端读取 Release 元数据并通过自身域名提供更新清单和 APK 下载；Android 客户端在设置页检查新版本、校验 SHA-256，并交给 Android 系统安装器完成安装。

## 范围

- 新增服务端 `/api/mobile/latest` 和 `/api/mobile/download/:version/:file`。
- 复用 `DESKTOP_RELEASES_TOKEN` 与 `DESKTOP_RELEASES_REPO` 作为 GitHub 发布源配置。
- 约定 Release tag 为 `android-v<semver>`，资产包含 APK、`.sha256`、`mobile-release.json`，可选 `mapping.txt`。
- Android 设置页增加更新入口，下载后校验摘要并唤起系统安装器。
- GitHub Actions 在 Android tag 上构建并创建 Release。
- 保留现有下载页作为人工下载入口，但不在页面中展示 GitHub 信息。

## 不在本阶段

- 不接入 NAS Gitea。
- 不实现 Google Play 自动发布。
- 不实现 FCM 发布后推送；后续阶段可复用现有设备注册能力增加 `app_update` 通知。
- 不实现静默安装；普通 APK 必须由 Android 系统向用户确认。

## 约束

- 服务端只向 GitHub API 发起请求，手机端不持有 GitHub token。
- Release 必须包含合法的版本、包名、版本号和 SHA-256；服务端对清单严格校验。
- 下载接口只允许安全文件名，并沿用服务端限流。
- 正式发布必须使用 Android release keystore；未配置签名密钥时 Actions 直接失败。
- 客户端只有在 Release 的 `packageName` 与当前安装包一致、`versionCode` 更高时才提示更新。

## 实施顺序

1. 添加 GitHub Release 清单读取器测试，先确认失败。
2. 实现服务端 Release 读取和下载路由，运行服务端测试与类型检查。
3. 加入 Android 原生安装器模块、更新查询和设置页入口，运行移动端类型检查。
4. 加入 GitHub Actions tag 发布流程和清单生成脚本，做本地脚本验证。
5. 构建 Android preview APK，检查包名、版本号、权限和 SHA-256；再运行整体验证。

## 验收

- GitHub fake Release 能被 `/api/mobile/latest` 正确读取。
- APK 下载通过服务端转发，未知资产返回 404，超限返回 429。
- Android 更新逻辑拒绝旧版本、错误包名和摘要不匹配的 APK。
- Actions 文件具备 tag 触发、签名密钥检查、APK 构建、清单生成和 Release 上传步骤。
- `bun test apps/server/test/mobile-release.test.ts`、服务端 typecheck、移动端 typecheck 通过。
