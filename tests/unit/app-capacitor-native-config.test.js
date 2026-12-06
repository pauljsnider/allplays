import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

function readProjectFile(path) {
    return readFileSync(path, 'utf8');
}

function readPlistStringValue(plist, key) {
    const pattern = new RegExp(`<key>${key}</key>\\s*<string>([^<]+)</string>`);
    return plist.match(pattern)?.[1] || '';
}

describe('Capacitor native config', () => {
    it('keeps Capacitor runtime and camera versions aligned across JavaScript manifests and lockfiles', () => {
        const rootPackage = JSON.parse(readProjectFile('package.json'));
        const rootPackageLock = JSON.parse(readProjectFile('package-lock.json'));
        const appPackage = JSON.parse(readProjectFile('apps/app/package.json'));
        const appPackageLock = JSON.parse(readProjectFile('apps/app/package-lock.json'));

        const rootRuntimePackages = ['@capacitor/android', '@capacitor/core', '@capacitor/ios'];
        rootRuntimePackages.forEach((dependency) => {
            expect(rootPackage.dependencies[dependency]).toBe('^8.5.3');
            expect(rootPackageLock.packages[''].dependencies[dependency]).toBe('^8.5.3');
            expect(rootPackageLock.packages[`node_modules/${dependency}`].version).toBe('8.5.3');
        });

        expect(rootPackage.devDependencies['@capacitor/cli']).toBe('^8.5.2');
        expect(rootPackageLock.packages[''].devDependencies['@capacitor/cli']).toBe('^8.5.2');
        expect(rootPackageLock.packages['node_modules/@capacitor/cli'].version).toBe('8.5.2');

        expect(rootPackage.dependencies['@capacitor/camera']).toBe('^8.2.5');
        expect(rootPackageLock.packages[''].dependencies['@capacitor/camera']).toBe('^8.2.5');
        expect(rootPackageLock.packages['node_modules/@capacitor/camera'].version).toBe('8.2.5');

        expect(appPackage.dependencies['@capacitor/core']).toBe('^8.5.3');
        expect(appPackage.dependencies['@capacitor/camera']).toBe('^8.2.5');
        expect(appPackageLock.packages[''].dependencies['@capacitor/core']).toBe('^8.5.3');
        expect(appPackageLock.packages[''].dependencies['@capacitor/camera']).toBe('^8.2.5');
        expect(appPackageLock.packages['node_modules/@capacitor/core'].version).toBe('8.5.3');
        expect(appPackageLock.packages['node_modules/@capacitor/camera'].version).toBe('8.2.5');
    });

    it('keeps the synchronized iOS SwiftPM runtime aligned with the JavaScript lockfile', () => {
        const rootPackageLock = JSON.parse(readProjectFile('package-lock.json'));
        const iosPackage = readProjectFile('ios/App/CapApp-SPM/Package.swift');
        const iosPackageResolvedSource = readProjectFile(
            'ios/App/App.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved'
        );
        const iosPackageResolved = JSON.parse(iosPackageResolvedSource);
        const expectedRuntimeVersion = rootPackageLock.packages['node_modules/@capacitor/ios'].version;
        const capacitorPins = iosPackageResolved.pins.filter(
            (pin) => pin.identity === 'capacitor-swift-pm'
        );
        const ionCameraPins = iosPackageResolved.pins.filter(
            (pin) => pin.identity === 'ion-ios-camera'
        );

        expect(iosPackage).toContain(
            `.package(url: "https://github.com/ionic-team/capacitor-swift-pm.git", exact: "${expectedRuntimeVersion}")`
        );
        expect(capacitorPins).toHaveLength(1);
        expect(capacitorPins[0]).toMatchObject({
            location: 'https://github.com/ionic-team/capacitor-swift-pm.git',
            state: { version: expectedRuntimeVersion }
        });
        expect(ionCameraPins).toHaveLength(1);
        expect(ionCameraPins[0]).toMatchObject({
            location: 'https://github.com/ionic-team/ion-ios-camera.git',
            state: { version: '1.0.5' }
        });
        expect(iosPackage).not.toContain('exact: "8.5.2"');
        expect(iosPackageResolvedSource).not.toMatch(
            /"identity"\s*:\s*"capacitor-swift-pm"[\s\S]*?"version"\s*:\s*"8\.5\.2"/
        );
    });

    it('keeps the synchronized Android runtime and camera plugin aligned with the JavaScript lockfile', () => {
        const rootPackageLock = JSON.parse(readProjectFile('package-lock.json'));
        const androidSettings = readProjectFile('android/capacitor.settings.gradle');
        const androidAppBuild = readProjectFile('android/app/build.gradle');
        const androidBuild = readProjectFile('android/app/capacitor.build.gradle');
        const androidProject = [
            readProjectFile('android/settings.gradle'),
            readProjectFile('android/build.gradle'),
            androidAppBuild,
            androidSettings,
            androidBuild
        ].join('\n');

        expect(rootPackageLock.packages['node_modules/@capacitor/android'].version).toBe('8.5.3');
        expect(rootPackageLock.packages['node_modules/@capacitor/core'].version).toBe('8.5.3');
        expect(androidSettings).toContain("project(':capacitor-android').projectDir = new File('../node_modules/@capacitor/android/capacitor')");
        expect(androidSettings).toContain("project(':capacitor-camera').projectDir = new File('../node_modules/@capacitor/camera/android')");
        expect(androidAppBuild).toContain("implementation project(':capacitor-android')");
        expect(androidBuild).toContain("implementation project(':capacitor-camera')");
        expect(androidProject).not.toContain('8.5.2');
    });

    it('declares splash screen and status bar plugins in app and native manifests', () => {
        const config = JSON.parse(readProjectFile('capacitor.config.json'));
        const rootPackage = JSON.parse(readProjectFile('package.json'));
        const appPackage = JSON.parse(readProjectFile('apps/app/package.json'));
        const rootPackageLock = readProjectFile('package-lock.json');
        const appPackageLock = readProjectFile('apps/app/package-lock.json');
        const androidSettings = readProjectFile('android/capacitor.settings.gradle');
        const androidBuild = readProjectFile('android/app/capacitor.build.gradle');
        const iosPackage = readProjectFile('ios/App/CapApp-SPM/Package.swift');

        expect(rootPackage.dependencies['@capacitor/keyboard']).toBeTruthy();
        expect(rootPackage.dependencies['@capacitor/splash-screen']).toBeTruthy();
        expect(rootPackage.dependencies['@capacitor/status-bar']).toBeTruthy();
        expect(appPackage.dependencies['@capacitor/keyboard']).toBeTruthy();
        expect(appPackage.dependencies['@capacitor/splash-screen']).toBeTruthy();
        expect(appPackage.dependencies['@capacitor/status-bar']).toBeTruthy();
        expect(rootPackageLock).toContain('"node_modules/@capacitor/keyboard"');
        expect(rootPackageLock).toContain('"node_modules/@capacitor/splash-screen"');
        expect(rootPackageLock).toContain('"node_modules/@capacitor/status-bar"');
        expect(appPackageLock).toContain('"node_modules/@capacitor/keyboard"');
        expect(appPackageLock).toContain('"node_modules/@capacitor/splash-screen"');
        expect(appPackageLock).toContain('"node_modules/@capacitor/status-bar"');

        expect(config.plugins.SplashScreen).toMatchObject({
            launchAutoHide: false,
            backgroundColor: '#f6f8fb',
            showSpinner: false
        });
        expect(config.plugins.StatusBar).toMatchObject({
            style: 'LIGHT',
            backgroundColor: '#ffffff',
            overlaysWebView: false
        });
        expect(config.plugins.SystemBars).toMatchObject({
            insetsHandling: 'disable'
        });
        expect(config.plugins.Keyboard).toMatchObject({
            resize: 'native',
            resizeOnFullScreen: true
        });

        expect(androidSettings).toContain("include ':capacitor-keyboard'");
        expect(androidSettings).toContain("include ':capacitor-splash-screen'");
        expect(androidSettings).toContain("include ':capacitor-status-bar'");
        expect(androidBuild).toContain("implementation project(':capacitor-keyboard')");
        expect(androidBuild).toContain("implementation project(':capacitor-splash-screen')");
        expect(androidBuild).toContain("implementation project(':capacitor-status-bar')");
        expect(iosPackage).toContain('CapacitorKeyboard');
        expect(iosPackage).toContain('CapacitorSplashScreen');
        expect(iosPackage).toContain('CapacitorStatusBar');
    });

    it('pins the app Vite dependency version in the npm lockfile', () => {
        const appPackage = JSON.parse(readProjectFile('apps/app/package.json'));
        const appPackageLock = JSON.parse(readProjectFile('apps/app/package-lock.json'));

        expect(existsSync('apps/app/pnpm-lock.yaml')).toBe(false);
        expect(appPackage.devDependencies.vite).toBe('^8.3.4');
        expect(appPackageLock.packages[''].devDependencies.vite).toBe('^8.3.4');
        expect(appPackageLock.packages['node_modules/vite'].version).toBe('8.3.4');
        const pluginReactVersion = appPackage.devDependencies['@vitejs/plugin-react'].replace(/^\^/, '');
        expect(appPackageLock.packages['node_modules/@vitejs/plugin-react'].version).toBe(pluginReactVersion);
    });

    it('keeps app dependency maintenance updates aligned across the manifest and npm lockfile', () => {
        const appPackage = JSON.parse(readProjectFile('apps/app/package.json'));
        const appPackageLock = JSON.parse(readProjectFile('apps/app/package-lock.json'));
        const expectedDependencies = {
            '@capawesome/capacitor-badge': {
                group: 'dependencies',
                specifier: '^8.0.4',
                version: '8.0.4'
            },
            dompurify: { group: 'dependencies', specifier: '^3.5.1', version: '3.5.1' },
            'lucide-react': { group: 'dependencies', specifier: '^1.55.0', version: '1.55.0' },
            'react-router-dom': { group: 'dependencies', specifier: '7.18.7', version: '7.18.7' },
            'web-vitals': { group: 'dependencies', specifier: '^6.2.3', version: '6.2.3' },
            '@vitejs/plugin-react': {
                group: 'devDependencies',
                specifier: '^6.1.2',
                version: '6.1.2'
            },
            autoprefixer: { group: 'devDependencies', specifier: '^10.6.1', version: '10.6.1' },
            eslint: { group: 'devDependencies', specifier: '^9.39.5', version: '9.39.5' },
            globals: { group: 'devDependencies', specifier: '^17.13.0', version: '17.13.0' },
            postcss: { group: 'devDependencies', specifier: '^8.5.29', version: '8.5.29' },
            prettier: { group: 'devDependencies', specifier: '^3.9.10', version: '3.9.10' },
            tailwindcss: { group: 'devDependencies', specifier: '^4.3.3', version: '4.3.3' },
            'typescript-eslint': {
                group: 'devDependencies',
                specifier: '^8.71.1',
                version: '8.71.1'
            },
            vite: { group: 'devDependencies', specifier: '^8.3.4', version: '8.3.4' }
        };

        Object.entries(expectedDependencies).forEach(([dependency, expected]) => {
            expect(appPackage[expected.group][dependency]).toBe(expected.specifier);
            expect(appPackageLock.packages[''][expected.group][dependency]).toBe(expected.specifier);
            expect(appPackageLock.packages[`node_modules/${dependency}`].version).toBe(expected.version);
        });
    });

    it('keeps the npm jsdom dependency graph aligned across root and app lockfiles', () => {
        const rootPackage = JSON.parse(readProjectFile('package.json'));
        const rootPackageLock = JSON.parse(readProjectFile('package-lock.json'));
        const appPackage = JSON.parse(readProjectFile('apps/app/package.json'));
        const appPackageLock = JSON.parse(readProjectFile('apps/app/package-lock.json'));

        expect(rootPackage.engines.node).toBe('>=22.19.0');
        expect(rootPackageLock.packages[''].engines.node).toBe('>=22.19.0');
        expect(appPackage.engines.node).toBe('>=22.19.0');
        expect(appPackageLock.packages[''].engines.node).toBe('>=22.19.0');
        expect(rootPackage.dependencies.jsdom).toBe('^30.1.2');
        expect(rootPackageLock.packages[''].dependencies.jsdom).toBe('^30.1.2');
        expect(rootPackageLock.packages['node_modules/jsdom'].version).toBe('30.1.2');
        expect(appPackage.devDependencies.jsdom).toBe('^30.1.2');
        expect(appPackageLock.packages[''].devDependencies.jsdom).toBe('^30.1.2');
        expect(appPackageLock.packages['node_modules/jsdom'].version).toBe('30.1.2');
        expect(appPackageLock.packages['node_modules/undici'].version).toBe('8.11.2');
        expect(appPackageLock.packages['node_modules/undici'].engines.node).toBe('>=22.19.0');
    });

    it('forces patched transitive dependency versions throughout the app npm lockfile', () => {
        const appPackage = JSON.parse(readProjectFile('apps/app/package.json'));
        const appPackageLock = JSON.parse(readProjectFile('apps/app/package-lock.json'));
        const patchedVersions = {
            '@grpc/grpc-js': '1.14.5',
            'brace-expansion': '5.0.8',
            minimatch: '10.2.5',
            'websocket-driver': '0.8.3'
        };

        expect(appPackage.overrides).toEqual(patchedVersions);

        Object.entries(patchedVersions).forEach(([dependency, version]) => {
            const resolvedVersions = Object.entries(appPackageLock.packages)
                .filter(([path]) => path === `node_modules/${dependency}` || path.endsWith(`/node_modules/${dependency}`))
                .map(([, packageMetadata]) => packageMetadata.version);

            expect(resolvedVersions).not.toHaveLength(0);
            expect(new Set(resolvedVersions)).toEqual(new Set([version]));
        });
    });

    it('wires App Check into both native shells without a SwiftPM identity collision', () => {
        const config = JSON.parse(readProjectFile('capacitor.config.json'));
        const rootPackage = JSON.parse(readProjectFile('package.json'));
        const rootPackageLock = JSON.parse(readProjectFile('package-lock.json'));
        const appPackage = JSON.parse(readProjectFile('apps/app/package.json'));
        const appPackageLock = JSON.parse(readProjectFile('apps/app/package-lock.json'));
        const androidSettings = readProjectFile('android/capacitor.settings.gradle');
        const androidBuild = readProjectFile('android/app/capacitor.build.gradle');
        const iosPackage = readProjectFile('ios/App/CapApp-SPM/Package.swift');
        const iosEntitlements = readProjectFile('ios/App/App/App.entitlements');
        const iosAppDelegate = readProjectFile('ios/App/App/AppDelegate.swift');

        const appCheckPackage = '@capacitor-firebase/app-check';
        const appCheckVersion = '8.5.2';

        expect(rootPackage.dependencies[appCheckPackage]).toBe(appCheckVersion);
        expect(appPackage.dependencies[appCheckPackage]).toBe(appCheckVersion);
        expect(rootPackageLock.packages[''].dependencies[appCheckPackage]).toBe(appCheckVersion);
        expect(appPackageLock.packages[''].dependencies[appCheckPackage]).toBe(appCheckVersion);
        expect(rootPackageLock.packages[`node_modules/${appCheckPackage}`].version).toBe(appCheckVersion);
        expect(appPackageLock.packages[`node_modules/${appCheckPackage}`].version).toBe(appCheckVersion);
        expect(androidSettings).toContain("include ':capacitor-firebase-app-check'");
        expect(androidBuild).toContain("implementation project(':capacitor-firebase-app-check')");
        expect(config.experimental.ios.spm.packageOptions['@capacitor-firebase/app-check']).toEqual({
            symlink: true
        });
        expect(iosPackage).toContain('path: "symlinks/CapacitorFirebaseAppCheck"');
        expect(iosEntitlements).toContain('com.apple.developer.devicecheck.appattest-environment');
        expect(iosEntitlements).toContain('<string>production</string>');

        const launchSetup = iosAppDelegate.slice(
            iosAppDelegate.indexOf('didFinishLaunchingWithOptions'),
            iosAppDelegate.indexOf('func applicationWillResignActive')
        );
        expect(iosAppDelegate).toContain('import FirebaseAppCheck');
        expect(iosAppDelegate).toContain('import FirebaseCore');
        expect(iosAppDelegate).toContain('return AppAttestProvider(app: app)');
        expect(launchSetup).toContain('#if DEBUG');
        expect(launchSetup).toContain('AppCheck.setAppCheckProviderFactory(AppCheckDebugProviderFactory())');
        expect(launchSetup).toContain('#else');
        expect(launchSetup).toContain('AppCheck.setAppCheckProviderFactory(AllPlaysAppCheckProviderFactory())');
        expect(launchSetup.indexOf('AppCheck.setAppCheckProviderFactory')).toBeLessThan(
            launchSetup.indexOf('return true')
        );
        expect(launchSetup).not.toContain('FirebaseApp.configure()');
    });

    it('uses an explicit token-free App Check debug build only for local simulator and debug APK commands', () => {
        const rootPackage = JSON.parse(readProjectFile('package.json'));
        const appPackage = JSON.parse(readProjectFile('apps/app/package.json'));

        expect(appPackage.scripts['build:native-debug']).toContain('vite build --mode native-debug');
        expect(appPackage.scripts['build:native-debug']).toContain('ALLPLAYS_APP_CHECK_NATIVE_DEBUG=1');
        expect(appPackage.scripts['build:native-debug']).not.toContain('VITE_APP_CHECK_DEBUG_TOKEN');
        expect(rootPackage.scripts['mobile:sync:native-debug']).toContain('build:native-debug');
        expect(rootPackage.scripts['mobile:build:ios']).toContain('mobile:sync:native-debug');
        expect(rootPackage.scripts['mobile:build:ios']).toContain('-configuration Debug');
        expect(rootPackage.scripts['mobile:build:android']).toContain('mobile:sync:native-debug');
        expect(rootPackage.scripts['mobile:build:android']).toContain(':app:assembleDebug');
        expect(rootPackage.scripts['mobile:run:android']).toContain('mobile:sync:native-debug');
        expect(rootPackage.scripts['mobile:run:android']).not.toContain('app:build');

        expect(appPackage.scripts['build:native']).toContain('ALLPLAYS_CAPACITOR_BUILD=1');
        expect(appPackage.scripts['build:native']).not.toContain('ALLPLAYS_APP_CHECK_NATIVE_DEBUG');
        expect(rootPackage.scripts['app:build']).not.toContain('native-debug');
        expect(rootPackage.scripts['app:build']).not.toContain('app:build:native');
        expect(rootPackage.scripts['app:build:native']).toContain('build:native');
        expect(rootPackage.scripts['mobile:sync']).toBe(
            'npm run prepare:ios-auth-spm && npm run app:build:native && npx cap sync'
        );
        expect(rootPackage.scripts['mobile:sync']).not.toContain('native-debug');
    });

    it('keeps Vitest and coverage peer versions aligned in the app npm lockfile', () => {
        const appPackage = JSON.parse(readProjectFile('apps/app/package.json'));
        const appPackageLock = JSON.parse(readProjectFile('apps/app/package-lock.json'));
        const vitestVersion = appPackage.devDependencies.vitest.replace(/^\^/, '');

        expect(appPackage.devDependencies['@vitest/coverage-v8']).toBe(`^${vitestVersion}`);
        expect(appPackageLock.packages[''].devDependencies.vitest).toBe(`^${vitestVersion}`);
        expect(appPackageLock.packages['node_modules/vitest'].version).toBe(vitestVersion);
        expect(appPackageLock.packages['node_modules/@vitest/coverage-v8'].peerDependencies.vitest).toBe(vitestVersion);
    });

    it('keeps shared dependency maintenance versions aligned across manifests and npm lockfiles', () => {
        const rootPackage = JSON.parse(readProjectFile('package.json'));
        const appPackage = JSON.parse(readProjectFile('apps/app/package.json'));
        const rootPackageLock = JSON.parse(readProjectFile('package-lock.json'));
        const appPackageLock = JSON.parse(readProjectFile('apps/app/package-lock.json'));
        const expectedDependencies = {
            '@capacitor-firebase/app-check': { specifier: '8.5.2', version: '8.5.2' },
            '@capacitor-firebase/authentication': { specifier: '^8.5.2', version: '8.5.2' },
            '@capacitor-firebase/messaging': { specifier: '^8.5.2', version: '8.5.2' },
            '@capacitor-firebase/performance': { specifier: '^8.5.2', version: '8.5.2' },
            '@capacitor/app': { specifier: '^8.1.2', version: '8.1.2' },
            '@capacitor/browser': { specifier: '^8.0.5', version: '8.0.5' },
            '@capacitor/camera': { specifier: '^8.2.5', version: '8.2.5' },
            '@capacitor/core': { specifier: '^8.5.3', version: '8.5.3' },
            '@capacitor/filesystem': { specifier: '^8.1.4', version: '8.1.4' },
            '@capacitor/keyboard': { specifier: '^8.0.6', version: '8.0.6' },
            '@capacitor/share': { specifier: '^8.0.3', version: '8.0.3' },
            '@capacitor/status-bar': { specifier: '^8.0.4', version: '8.0.4' },
            '@capgo/capacitor-speech-recognition': { specifier: '^8.4.1', version: '8.4.1' },
            firebase: { specifier: '12.19.0', version: '12.19.0' },
            'web-vitals': { specifier: '^6.2.3', version: '6.2.3' }
        };

        Object.entries(expectedDependencies).forEach(([dependency, expected]) => {
            expect(rootPackage.dependencies[dependency]).toBe(expected.specifier);
            expect(appPackage.dependencies[dependency]).toBe(expected.specifier);
            expect(rootPackageLock.packages[''].dependencies[dependency]).toBe(expected.specifier);
            expect(appPackageLock.packages[''].dependencies[dependency]).toBe(expected.specifier);
            expect(rootPackageLock.packages[`node_modules/${dependency}`].version).toBe(expected.version);
            expect(appPackageLock.packages[`node_modules/${dependency}`].version).toBe(expected.version);
        });
    });

    it('wires first paint splash hiding and status bar setup into the app bootstrap', () => {
        const main = readProjectFile('apps/app/src/main.tsx');
        const nativeAppearance = readProjectFile('apps/app/src/lib/nativeAppearance.ts');

        expect(main).toContain('initializeNativeAppearance');
        expect(main).toContain('hideNativeSplashScreen');
        expect(nativeAppearance).toContain("import('@capacitor/status-bar')");
        expect(nativeAppearance).toContain("import('@capacitor/splash-screen')");
        expect(nativeAppearance).toContain('StatusBar.setOverlaysWebView({ overlay: false })');
        expect(nativeAppearance).toContain('StatusBar.setStyle({ style: Style.Light })');
        expect(nativeAppearance).toContain('StatusBar.setBackgroundColor({ color: \'#ffffff\' })');
        expect(nativeAppearance).toContain('SplashScreen.hide({ fadeOutDuration: 150 })');
    });

    it('keeps safe-area CSS and native deep-link declarations in place', () => {
        const appCss = readProjectFile('apps/app/src/styles/index.css');
        const androidManifest = readProjectFile('android/app/src/main/AndroidManifest.xml');
        const iosInfo = readProjectFile('ios/App/App/Info.plist');
        const iosEntitlements = readProjectFile('ios/App/App/App.entitlements');

        expect(appCss).toContain('env(safe-area-inset-top)');
        expect(appCss).toContain('env(safe-area-inset-bottom)');
        expect(appCss).toContain('--app-search-keyboard-inset');
        expect(androidManifest).toContain('android:autoVerify="true"');
        expect(androidManifest).toContain('android:host="allplays.ai"');
        expect(androidManifest).toContain('android:path="/app"');
        expect(androidManifest).toContain('android:pathPrefix="/app/"');
        expect(androidManifest).not.toContain('android:pathPrefix="/app" />');
        expect(androidManifest).not.toContain('android:path="/app.html"');
        expect(androidManifest).toContain('android:scheme="allplays"');
        expect(androidManifest).toContain('android:windowSoftInputMode="adjustResize"');
        expect(iosInfo).toContain('<string>allplays</string>');
        expect(iosInfo).toContain('<string>ai.allplays.lite</string>');
        expect(iosEntitlements).toContain('com.apple.developer.associated-domains');
        expect(iosEntitlements).toContain('applinks:allplays.ai');
    });

    it('disables Android backup so the persisted Firebase session cannot be exfiltrated via adb backup (#3417)', () => {
        const androidManifest = readProjectFile('android/app/src/main/AndroidManifest.xml');
        const extractionRules = readProjectFile('android/app/src/main/res/xml/data_extraction_rules.xml');

        // The WebView stores a Firebase refresh/ID token in localStorage, so no app
        // data may be captured by backup or device transfer.
        expect(androidManifest).toContain('android:allowBackup="false"');
        expect(androidManifest).not.toContain('android:allowBackup="true"');
        expect(androidManifest).toContain('android:fullBackupContent="false"');
        expect(androidManifest).toContain('android:dataExtractionRules="@xml/data_extraction_rules"');

        expect(extractionRules).toContain('<cloud-backup>');
        expect(extractionRules).toContain('<device-transfer>');
        expect(extractionRules).toContain('<exclude domain="root" />');
        expect(extractionRules).toContain('<exclude domain="database" />');
        expect(extractionRules).toContain('<exclude domain="sharedpref" />');
    });

    it('describes shared iOS camera and photo access for profile images and statsheet capture', () => {
        const iosInfo = readProjectFile('ios/App/App/Info.plist');
        const cameraDescription = readPlistStringValue(iosInfo, 'NSCameraUsageDescription').toLowerCase();
        const photoDescription = readPlistStringValue(iosInfo, 'NSPhotoLibraryUsageDescription').toLowerCase();

        expect(cameraDescription).toContain('profile');
        expect(cameraDescription).toContain('stat sheet');
        expect(cameraDescription).toContain('game-day');
        expect(photoDescription).toContain('profile');
        expect(photoDescription).toContain('stat sheet');
        expect(photoDescription).toContain('game-day');
    });
});
