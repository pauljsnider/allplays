export default {
    testDir: './tests/integration',
    testMatch: 'watch-evidence-sdk.spec.js',
    workers: 1,
    timeout: 45000,
    use: { browserName: 'chromium', baseURL: 'http://127.0.0.1:4179' },
    webServer: {
        command: 'node tests/integration/watch-evidence-server.mjs',
        url: 'http://127.0.0.1:4179',
        reuseExistingServer: false
    }
};
