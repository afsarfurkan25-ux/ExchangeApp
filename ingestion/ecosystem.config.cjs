module.exports = {
    apps: [
        {
            name: 'kurmatik-ingestion',
            script: './src/supervisor.js',
            cwd: __dirname,
            node_args: '--env-file=.env',
            instances: 1,
            exec_mode: 'fork',
            autorestart: true,
            max_restarts: 50,
            restart_delay: 3000,
            max_memory_restart: '350M',
            env: {
                NODE_ENV: 'production',
                HEALTH_HOST: '127.0.0.1',
                HEALTH_PORT: '9090',
            },
        },
    ],
};
