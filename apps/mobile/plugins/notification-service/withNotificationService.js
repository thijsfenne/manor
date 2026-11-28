// Adds the notification service extension that turns a persona's push into an iOS
// communication notification: her face as the sender's picture, the app icon small in
// its corner. `expo prebuild -p ios --clean` writes the target from here; the ios folder
// is generated and never committed.
const fs = require('node:fs')
const path = require('node:path')
const { withDangerousMod, withEntitlementsPlist, withInfoPlist, withXcodeProject } = require('expo/config-plugins')

const TARGET = 'ManorNotificationService'
const SOURCE = 'NotificationService.swift'
const INFO_PLIST = `${TARGET}-Info.plist`
const ENTITLEMENTS = `${TARGET}.entitlements`
const COMMUNICATION = 'com.apple.developer.usernotifications.communication'
const APP_GROUPS = 'com.apple.security.application-groups'

const union = (list, value) => (Array.isArray(list) ? (list.includes(value) ? list : [...list, value]) : [value])

const plist = (entries) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
${entries}
</dict>
</plist>
`

const infoPlist = (group) => plist(`  <key>CFBundleDevelopmentRegion</key><string>$(DEVELOPMENT_LANGUAGE)</string>
  <key>CFBundleDisplayName</key><string>${TARGET}</string>
  <key>CFBundleExecutable</key><string>$(EXECUTABLE_NAME)</string>
  <key>CFBundleIdentifier</key><string>$(PRODUCT_BUNDLE_IDENTIFIER)</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleName</key><string>$(PRODUCT_NAME)</string>
  <key>CFBundlePackageType</key><string>$(PRODUCT_BUNDLE_PACKAGE_TYPE)</string>
  <key>CFBundleShortVersionString</key><string>$(MARKETING_VERSION)</string>
  <key>CFBundleVersion</key><string>$(CURRENT_PROJECT_VERSION)</string>
  <key>ManorAppGroup</key><string>${group}</string>
  <key>NSExtension</key>
  <dict>
    <key>NSExtensionAttributes</key>
    <dict>
      <key>IntentsSupported</key><array><string>INSendMessageIntent</string></array>
    </dict>
    <key>NSExtensionPointIdentifier</key><string>com.apple.usernotifications.service</string>
    <key>NSExtensionPrincipalClass</key><string>$(PRODUCT_MODULE_NAME).NotificationService</string>
  </dict>`)

const entitlements = (group) => plist(`  <key>${APP_GROUPS}</key>
  <array><string>${group}</string></array>`)

module.exports = function withNotificationService(config) {
  const bundleId = config.ios?.bundleIdentifier
  if (!bundleId) throw new Error('withNotificationService needs ios.bundleIdentifier.')
  const group = `group.${bundleId}`
  const extensionId = `${bundleId}.${TARGET}`

  // EAS signs an extension only when the config names it.
  const eas = config.extra?.eas ?? {}
  const experimental = eas.build?.experimental ?? {}
  const appExtensions = (experimental.ios?.appExtensions ?? []).filter((item) => item.targetName !== TARGET)
  config.extra = {
    ...config.extra,
    eas: {
      ...eas,
      build: {
        ...eas.build,
        experimental: {
          ...experimental,
          ios: {
            ...experimental.ios,
            appExtensions: [...appExtensions, { targetName: TARGET, bundleIdentifier: extensionId, entitlements: { [APP_GROUPS]: [group] } }],
          },
        },
      },
    },
  }

  config = withEntitlementsPlist(config, (mod) => {
    mod.modResults[COMMUNICATION] = true
    mod.modResults[APP_GROUPS] = union(mod.modResults[APP_GROUPS], group)
    return mod
  })

  config = withInfoPlist(config, (mod) => {
    mod.modResults.NSUserActivityTypes = union(mod.modResults.NSUserActivityTypes, 'INSendMessageIntent')
    return mod
  })

  config = withDangerousMod(config, ['ios', async (mod) => {
    const folder = path.join(mod.modRequest.platformProjectRoot, TARGET)
    fs.mkdirSync(folder, { recursive: true })
    fs.copyFileSync(require.resolve(`./${SOURCE}`), path.join(folder, SOURCE))
    fs.writeFileSync(path.join(folder, INFO_PLIST), infoPlist(group))
    fs.writeFileSync(path.join(folder, ENTITLEMENTS), entitlements(group))
    return mod
  }])

  config = withXcodeProject(config, (mod) => {
    const project = mod.modResults
    if (project.pbxTargetByName(TARGET) !== null) return mod
    const objects = project.hash.project.objects
    objects.PBXTargetDependency = objects.PBXTargetDependency ?? {}
    objects.PBXContainerItemProxy = objects.PBXContainerItemProxy ?? {}

    const files = project.addPbxGroup([SOURCE, INFO_PLIST, ENTITLEMENTS], TARGET, TARGET)
    project.addToPbxGroup(files.uuid, project.getFirstProject().firstProject.mainGroup)

    const target = project.addTarget(TARGET, 'app_extension', TARGET, extensionId)
    project.addBuildPhase([SOURCE], 'PBXSourcesBuildPhase', 'Sources', target.uuid)
    project.addBuildPhase([], 'PBXResourcesBuildPhase', 'Resources', target.uuid)
    project.addBuildPhase([], 'PBXFrameworksBuildPhase', 'Frameworks', target.uuid)

    // The app's own settings, so the extension builds for the same devices.
    const appSettings = mainBuildSettings(project)
    const configurations = project.pbxXCBuildConfigurationSection()
    for (const key of Object.keys(configurations)) {
      const settings = configurations[key].buildSettings
      if (settings === undefined || settings.PRODUCT_NAME !== `"${TARGET}"`) continue
      Object.assign(settings, {
        APPLICATION_EXTENSION_API_ONLY: 'YES',
        CODE_SIGN_ENTITLEMENTS: `${TARGET}/${ENTITLEMENTS}`,
        CODE_SIGN_STYLE: 'Automatic',
        // The versions Expo writes into the app's own plist, which the extension's must equal.
        CURRENT_PROJECT_VERSION: config.ios?.buildNumber ?? '1',
        IPHONEOS_DEPLOYMENT_TARGET: appSettings.IPHONEOS_DEPLOYMENT_TARGET ?? '16.4',
        MARKETING_VERSION: config.version ?? '1.0.0',
        SWIFT_VERSION: '5.0',
        TARGETED_DEVICE_FAMILY: appSettings.TARGETED_DEVICE_FAMILY ?? '"1,2"',
        ...(config.ios?.appleTeamId === undefined ? {} : { DEVELOPMENT_TEAM: config.ios.appleTeamId }),
      })
    }
    return mod
  })

  return config
}

/** The first target's Release settings, which carry the deployment target and device family prebuild wrote. */
function mainBuildSettings(project) {
  const main = project.getFirstTarget().firstTarget
  const list = project.pbxXCConfigurationList()[main.buildConfigurationList]
  const release = list?.buildConfigurations.find((item) => item.comment === 'Release') ?? list?.buildConfigurations[0]
  return (release && project.pbxXCBuildConfigurationSection()[release.value]?.buildSettings) ?? {}
}
