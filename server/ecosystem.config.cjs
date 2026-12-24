module.exports = {
    apps: [
        {
            name: 'kurmatik-api',
            script: './src/index.js',
            cwd: __dirname,
            instances: 1,
            exec_mode: 'fork',
            autorestart: true,
            max_restarts: 50,
            restart_delay: 2000,
            max_memory_restart: '300M',
            env: {
                NODE_ENV: 'production',
                API_HOST: '127.0.0.1',
                API_PORT: '4100',
            },
        },
    ],
};
