// ==========================================
// BANK MANAGEMENT SYSTEM - COMPLETE SERVER
// ==========================================

const express = require('express');
const cors = require('cors');
require('dotenv').config();

// Import routes
const authRoutes = require('./routes/auth');
const dashboardRoutes = require('./routes/dashboard');
const customerRoutes = require('./routes/customers');
const accountRoutes = require('./routes/accounts');
const transactionRoutes = require('./routes/transactions');

// Import middleware
const { 
    logRequests, 
    corsMiddleware, 
    securityHeaders, 
    sanitizeInput,
    rateLimit 
} = require('./middleware/auth');

// Import database initialization
const { initializeDatabase, testConnection } = require('./config/database');

const app = express();
const PORT = process.env.PORT || 3000;

// ==========================================
// SECURITY & MIDDLEWARE SETUP
// ==========================================

// Security headers
app.use(securityHeaders);

// CORS configuration
if (process.env.NODE_ENV === 'production') {
    app.use(cors({
        origin: process.env.FRONTEND_URL || 'https://yourdomain.com',
        credentials: true,
        methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'],
        allowedHeaders: ['Content-Type', 'Authorization']
    }));
} else {
    app.use(cors()); // Allow all origins in development
}

// Rate limiting for API routes
app.use('/api/', rateLimit(100, 15 * 60 * 1000)); // 100 requests per 15 minutes

// Body parsing middleware
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Input sanitization
app.use(sanitizeInput);

// Request logging (in development)
if (process.env.NODE_ENV !== 'production') {
    app.use(logRequests);
}

// Serve static files
app.use(express.static('public'));

// ==========================================
// API ROUTES
// ==========================================

// Health check endpoint
app.get('/api/health', async (req, res) => {
    try {
        const dbConnected = await testConnection();
        
        res.json({ 
            status: 'OK',
            message: 'Bank Management System API is running',
            version: '1.0.0',
            timestamp: new Date().toISOString(),
            database: dbConnected ? 'Connected' : 'Disconnected',
            environment: process.env.NODE_ENV || 'development'
        });
    } catch (error) {
        res.status(500).json({
            status: 'ERROR',
            message: 'Health check failed',
            error: error.message
        });
    }
});

// API status endpoint
app.get('/api/status', (req, res) => {
    res.json({
        api: 'Bank Management System',
        version: '1.0.0',
        status: 'active',
        uptime: process.uptime(),
        memory: process.memoryUsage(),
        timestamp: new Date().toISOString()
    });
});

// Authentication routes
app.use('/api/auth', authRoutes);

// Dashboard routes
app.use('/api/dashboard', dashboardRoutes);

// Customer management routes
app.use('/api/customers', customerRoutes);

// Account management routes
app.use('/api/accounts', accountRoutes);

// Transaction management routes
app.use('/api/transactions', transactionRoutes);

// ==========================================
// MAIN APPLICATION ROUTES
// ==========================================

// Serve main page
app.get('/', (req, res) => {
    res.sendFile(__dirname + '/public/index.html');
});

// Admin panel (future implementation)
app.get('/admin', (req, res) => {
    res.sendFile(__dirname + '/public/index.html');
});

// Reports (future implementation)
app.get('/reports', (req, res) => {
    res.sendFile(__dirname + '/public/index.html');
});

// ==========================================
// API DOCUMENTATION ROUTE
// ==========================================

app.get('/api/docs', (req, res) => {
    const apiDocs = {
        title: 'Bank Management System API Documentation',
        version: '1.0.0',
        baseUrl: `${req.protocol}://${req.get('host')}/api`,
        endpoints: {
            authentication: {
                'POST /auth/login': 'User login',
                'POST /auth/logout': 'User logout',
                'GET /auth/verify': 'Verify JWT token',
                'POST /auth/change-password': 'Change user password',
                'GET /auth/profile': 'Get user profile',
                'PUT /auth/profile': 'Update user profile',
                'POST /auth/refresh': 'Refresh JWT token'
            },
            dashboard: {
                'GET /dashboard/stats': 'Get dashboard statistics',
                'GET /dashboard/recent-transactions': 'Get recent transactions',
                'GET /dashboard/transaction-analytics': 'Get transaction analytics',
                'GET /dashboard/top-customers': 'Get top customers by balance',
                'GET /dashboard/account-summary': 'Get account summary',
                'GET /dashboard/announcements': 'Get system announcements',
                'GET /dashboard/quick-actions': 'Get quick actions (admin only)',
                'GET /dashboard/export/:type': 'Export data (admin/manager only)'
            },
            customers: {
                'GET /customers': 'Get all customers with pagination',
                'GET /customers/:id': 'Get customer by ID',
                'POST /customers': 'Create new customer (admin/manager)',
                'PUT /customers/:id': 'Update customer (admin/manager)',
                'PATCH /customers/:id/deactivate': 'Deactivate customer (admin/manager)',
                'GET /customers/search/advanced': 'Advanced customer search',
                'GET /customers/stats/overview': 'Get customer statistics'
            },
            accounts: {
                'GET /accounts': 'Get all accounts with pagination',
                'GET /accounts/:id': 'Get account by ID',
                'POST /accounts': 'Create new account (admin/manager)',
                'PUT /accounts/:id': 'Update account (admin/manager)',
                'PATCH /accounts/:id/freeze': 'Freeze/unfreeze account (admin/manager)',
                'GET /accounts/:id/balance': 'Get account balance',
                'GET /accounts/stats/overview': 'Get account statistics',
                'POST /accounts/bulk/status-update': 'Bulk account status update (admin only)'
            },
            transactions: {
                'GET /transactions': 'Get all transactions with pagination and filters',
                'GET /transactions/:id': 'Get transaction by ID',
                'POST /transactions': 'Create new transaction',
                'POST /transactions/:id/reverse': 'Reverse transaction (admin/manager)',
                'GET /transactions/analytics/summary': 'Get transaction analytics',
                'GET /transactions/export/csv': 'Export transactions to CSV (admin/manager)'
            }
        },
        authentication: {
            type: 'Bearer Token (JWT)',
            header: 'Authorization: Bearer <token>',
            login: 'POST /api/auth/login with username and password',
            defaultCredentials: {
                username: 'admin',
                password: 'password'
            }
        },
        responseFormat: {
            success: {
                status: 200,
                body: 'JSON object with requested data'
            },
            error: {
                status: '4xx or 5xx',
                body: {
                    error: 'Error type',
                    message: 'Human readable error message'
                }
            }
        }
    };

    res.json(apiDocs);
});

// ==========================================
// ERROR HANDLING MIDDLEWARE
// ==========================================

// 404 Handler for API routes
app.use('/api/*', (req, res) => {
    res.status(404).json({ 
        error: 'API endpoint not found',
        path: req.path,
        method: req.method,
        message: 'The requested API endpoint does not exist.',
        availableEndpoints: '/api/docs'
    });
});

// Global error handling middleware
app.use((err, req, res, next) => {
    console.error('🚨 Global Error Handler:', {
        error: err.message,
        stack: err.stack,
        url: req.url,
        method: req.method,
        ip: req.ip,
        userAgent: req.get('User-Agent'),
        timestamp: new Date().toISOString()
    });

    // Don't expose error details in production
    const isDevelopment = process.env.NODE_ENV !== 'production';
    
    res.status(err.status || 500).json({
        error: 'Internal server error',
        message: isDevelopment ? err.message : 'An unexpected error occurred. Please try again.',
        ...(isDevelopment && { stack: err.stack }),
        timestamp: new Date().toISOString(),
        requestId: req.headers['x-request-id'] || 'unknown'
    });
});

// 404 Handler for non-API routes (serve main app)
app.use('*', (req, res) => {
    res.sendFile(__dirname + '/public/index.html');
});

// ==========================================
// DATABASE INITIALIZATION & SERVER STARTUP
// ==========================================

async function startServer() {
    try {
        console.log('🔄 Starting Bank Management System...');
        
        // Test database connection
        console.log('🔄 Testing database connection...');
        const dbConnected = await testConnection();
        
        if (!dbConnected) {
            console.error('❌ Database connection failed. Please check your configuration.');
            process.exit(1);
        }
        
        // Initialize database
        console.log('🔄 Initializing database...');
        await initializeDatabase();
        
        // Start HTTP server
        const server = app.listen(PORT, () => {
            console.log('');
            console.log('🚀 Bank Management System Server Started Successfully!');
            console.log('=====================================');
            console.log(`📍 Server URL: http://localhost:${PORT}`);
            console.log(`🌍 Environment: ${process.env.NODE_ENV || 'development'}`);
            console.log(`🗄️  Database: MySQL connection established`);
            console.log(`🔐 Default Login: admin / password`);
            console.log('');
            console.log('📋 Available Endpoints:');
            console.log(`   🏠 Main App: http://localhost:${PORT}`);
            console.log(`   🔧 Health Check: http://localhost:${PORT}/api/health`);
            console.log(`   📚 API Docs: http://localhost:${PORT}/api/docs`);
            console.log(`   📊 Status: http://localhost:${PORT}/api/status`);
            console.log('=====================================');
            console.log('✅ Ready to accept connections!');
            console.log('');
        });

        // Handle server errors
        server.on('error', (error) => {
            if (error.code === 'EADDRINUSE') {
                console.error(`❌ Port ${PORT} is already in use. Please use a different port.`);
                console.error(`   Try setting PORT environment variable: PORT=3001 npm start`);
            } else {
                console.error('❌ Server error:', error.message);
            }
            process.exit(1);
        });

        // Graceful shutdown handlers
        const gracefulShutdown = (signal) => {
            console.log(`\n🛑 Received ${signal}. Starting graceful shutdown...`);
            
            server.close((err) => {
                if (err) {
                    console.error('❌ Error during server shutdown:', err);
                    process.exit(1);
                }
                
                console.log('✅ HTTP server closed.');
                console.log('👋 Bank Management System shut down gracefully.');
                process.exit(0);
            });

            // Force shutdown after 10 seconds
            setTimeout(() => {
                console.error('❌ Forced shutdown after timeout');
                process.exit(1);
            }, 10000);
        };

        // Handle shutdown signals
        process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
        process.on('SIGINT', () => gracefulShutdown('SIGINT'));

        // Handle uncaught exceptions
        process.on('uncaughtException', (error) => {
            console.error('🚨 Uncaught Exception:', error);
            gracefulShutdown('UNCAUGHT_EXCEPTION');
        });

        // Handle unhandled promise rejections
        process.on('unhandledRejection', (reason, promise) => {
            console.error('🚨 Unhandled Rejection at:', promise, 'reason:', reason);
            gracefulShutdown('UNHANDLED_REJECTION');
        });

    } catch (error) {
        console.error('❌ Failed to start server:', error);
        console.error('Please check your configuration and try again.');
        process.exit(1);
    }
}

// ==========================================
// APPLICATION BOOTSTRAP
// ==========================================

// Start the server
startServer();

// Export app for testing
module.exports = app;