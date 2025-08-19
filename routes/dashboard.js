// ==========================================
// DASHBOARD ROUTES
// ==========================================

const express = require('express');
const { pool } = require('../config/database');
const { authenticateToken, requireRole } = require('../middleware/auth');

const router = express.Router();

// ==========================================
// DASHBOARD STATISTICS
// ==========================================

router.get('/stats', authenticateToken, async (req, res) => {
    try {
        // Get total customers count
        const [customerCount] = await pool.execute(
            'SELECT COUNT(*) as total FROM customers WHERE is_active = TRUE'
        );

        // Get active accounts count
        const [accountCount] = await pool.execute(
            'SELECT COUNT(*) as total FROM accounts WHERE is_active = TRUE'
        );

        // Get total deposits (savings + checking + business accounts)
        const [totalDeposits] = await pool.execute(
            'SELECT SUM(balance) as total FROM accounts WHERE account_type IN ("savings", "checking", "business") AND is_active = TRUE'
        );

        // Get total loans
        const [totalLoans] = await pool.execute(
            'SELECT SUM(ABS(balance)) as total FROM accounts WHERE account_type = "loan" AND is_active = TRUE'
        );

        // Get today's transaction count
        const [todayTransactions] = await pool.execute(
            'SELECT COUNT(*) as total FROM transactions WHERE DATE(created_at) = CURDATE()'
        );

        // Get monthly growth (current month vs previous month)
        const [monthlyGrowth] = await pool.execute(`
            SELECT 
                COUNT(CASE WHEN MONTH(created_at) = MONTH(CURDATE()) AND YEAR(created_at) = YEAR(CURDATE()) THEN 1 END) as current_month,
                COUNT(CASE WHEN MONTH(created_at) = MONTH(CURDATE() - INTERVAL 1 MONTH) AND YEAR(created_at) = YEAR(CURDATE() - INTERVAL 1 MONTH) THEN 1 END) as previous_month
            FROM customers 
            WHERE is_active = TRUE
        `);

        // Calculate growth percentage
        const currentMonth = monthlyGrowth[0].current_month || 0;
        const previousMonth = monthlyGrowth[0].previous_month || 1; // Avoid division by zero
        const growthPercentage = ((currentMonth - previousMonth) / previousMonth * 100).toFixed(1);

        // Get account type distribution
        const [accountTypes] = await pool.execute(`
            SELECT 
                account_type,
                COUNT(*) as count,
                SUM(balance) as total_balance
            FROM accounts 
            WHERE is_active = TRUE 
            GROUP BY account_type
        `);

        res.json({
            totalCustomers: customerCount[0].total || 0,
            activeAccounts: accountCount[0].total || 0,
            totalDeposits: totalDeposits[0].total || 0,
            loansGiven: totalLoans[0].total || 0,
            todayTransactions: todayTransactions[0].total || 0,
            customerGrowth: `${growthPercentage}%`,
            accountDistribution: accountTypes,
            lastUpdated: new Date().toISOString()
        });

    } catch (error) {
        console.error('Dashboard stats error:', error);
        res.status(500).json({ 
            error: 'Failed to fetch dashboard statistics',
            message: 'An error occurred while retrieving dashboard data.'
        });
    }
});

// ==========================================
// RECENT TRANSACTIONS
// ==========================================

router.get('/recent-transactions', authenticateToken, async (req, res) => {
    try {
        const limit = parseInt(req.query.limit) || 10;
        const offset = parseInt(req.query.offset) || 0;

        const [transactions] = await pool.execute(`
            SELECT 
                t.id,
                t.transaction_id,
                a.account_number,
                CONCAT(c.first_name, ' ', c.last_name) as customer_name,
                t.transaction_type,
                t.amount,
                t.description,
                t.created_at,
                t.status,
                t.balance_after
            FROM transactions t
            JOIN accounts a ON t.account_id = a.id
            JOIN customers c ON a.customer_id = c.id
            ORDER BY t.created_at DESC
            LIMIT ? OFFSET ?
        `, [limit, offset]);

        // Get total count for pagination
        const [totalCount] = await pool.execute(
            'SELECT COUNT(*) as total FROM transactions'
        );

        res.json({
            transactions,
            pagination: {
                total: totalCount[0].total,
                limit,
                offset,
                hasMore: (offset + limit) < totalCount[0].total
            }
        });

    } catch (error) {
        console.error('Recent transactions error:', error);
        res.status(500).json({ 
            error: 'Failed to fetch recent transactions',
            message: 'An error occurred while retrieving transaction data.'
        });
    }
});

// ==========================================
// TRANSACTION ANALYTICS
// ==========================================

router.get('/transaction-analytics', authenticateToken, async (req, res) => {
    try {
        const days = parseInt(req.query.days) || 30;

        // Daily transaction volume for the last N days
        const [dailyVolume] = await pool.execute(`
            SELECT 
                DATE(created_at) as date,
                transaction_type,
                COUNT(*) as count,
                SUM(amount) as total_amount
            FROM transactions 
            WHERE created_at >= DATE_SUB(CURDATE(), INTERVAL ? DAY)
            GROUP BY DATE(created_at), transaction_type
            ORDER BY date DESC, transaction_type
        `, [days]);

        // Transaction type distribution
        const [typeDistribution] = await pool.execute(`
            SELECT 
                transaction_type,
                COUNT(*) as count,
                SUM(amount) as total_amount,
                AVG(amount) as avg_amount
            FROM transactions 
            WHERE created_at >= DATE_SUB(CURDATE(), INTERVAL ? DAY)
            GROUP BY transaction_type
            ORDER BY total_amount DESC
        `, [days]);

        // Hourly distribution (to identify peak hours)
        const [hourlyDistribution] = await pool.execute(`
            SELECT 
                HOUR(created_at) as hour,
                COUNT(*) as count
            FROM transactions 
            WHERE created_at >= DATE_SUB(CURDATE(), INTERVAL ? DAY)
            GROUP BY HOUR(created_at)
            ORDER BY hour
        `, [days]);

        res.json({
            period: `Last ${days} days`,
            dailyVolume,
            typeDistribution,
            hourlyDistribution,
            generatedAt: new Date().toISOString()
        });

    } catch (error) {
        console.error('Transaction analytics error:', error);
        res.status(500).json({ 
            error: 'Failed to fetch transaction analytics',
            message: 'An error occurred while retrieving analytics data.'
        });
    }
});

// ==========================================
// TOP CUSTOMERS
// ==========================================

router.get('/top-customers', authenticateToken, async (req, res) => {
    try {
        const limit = parseInt(req.query.limit) || 10;

        const [topCustomers] = await pool.execute(`
            SELECT 
                c.id,
                c.customer_id,
                CONCAT(c.first_name, ' ', c.last_name) as full_name,
                c.email,
                COUNT(DISTINCT a.id) as account_count,
                SUM(a.balance) as total_balance,
                COUNT(t.id) as transaction_count,
                MAX(t.created_at) as last_transaction
            FROM customers c
            LEFT JOIN accounts a ON c.id = a.customer_id AND a.is_active = TRUE
            LEFT JOIN transactions t ON a.id = t.account_id
            WHERE c.is_active = TRUE
            GROUP BY c.id, c.customer_id, c.first_name, c.last_name, c.email
            HAVING total_balance > 0
            ORDER BY total_balance DESC
            LIMIT ?
        `, [limit]);

        res.json({
            topCustomers,
            generatedAt: new Date().toISOString()
        });

    } catch (error) {
        console.error('Top customers error:', error);
        res.status(500).json({ 
            error: 'Failed to fetch top customers',
            message: 'An error occurred while retrieving customer data.'
        });
    }
});

// ==========================================
// ACCOUNT SUMMARY
// ==========================================

router.get('/account-summary', authenticateToken, async (req, res) => {
    try {
        // Account status summary
        const [accountStatus] = await pool.execute(`
            SELECT 
                is_active,
                account_type,
                COUNT(*) as count,
                SUM(balance) as total_balance,
                AVG(balance) as avg_balance
            FROM accounts 
            GROUP BY is_active, account_type
            ORDER BY account_type, is_active DESC
        `);

        // Low balance accounts (accounts with balance < 1000)
        const [lowBalanceAccounts] = await pool.execute(`
            SELECT 
                a.account_number,
                CONCAT(c.first_name, ' ', c.last_name) as customer_name,
                a.account_type,
                a.balance,
                a.updated_at
            FROM accounts a
            JOIN customers c ON a.customer_id = c.id
            WHERE a.balance < 1000 AND a.is_active = TRUE
            ORDER BY a.balance ASC
            LIMIT 20
        `);

        // Inactive accounts
        const [inactiveAccounts] = await pool.execute(`
            SELECT 
                a.account_number,
                CONCAT(c.first_name, ' ', c.last_name) as customer_name,
                a.account_type,
                a.balance,
                a.updated_at
            FROM accounts a
            JOIN customers c ON a.customer_id = c.id
            WHERE a.is_active = FALSE
            ORDER BY a.updated_at DESC
            LIMIT 10
        `);

        res.json({
            accountStatus,
            lowBalanceAccounts,
            inactiveAccounts,
            generatedAt: new Date().toISOString()
        });

    } catch (error) {
        console.error('Account summary error:', error);
        res.status(500).json({ 
            error: 'Failed to fetch account summary',
            message: 'An error occurred while retrieving account data.'
        });
    }
});

// ==========================================
// SYSTEM ANNOUNCEMENTS
// ==========================================

router.get('/announcements', authenticateToken, async (req, res) => {
    try {
        const [announcements] = await pool.execute(`
            SELECT 
                a.id,
                a.title,
                a.content,
                a.type,
                a.priority,
                a.created_at,
                a.expires_at,
                u.full_name as created_by_name
            FROM announcements a
            JOIN users u ON a.created_by = u.id
            WHERE a.is_active = TRUE 
            AND (a.expires_at IS NULL OR a.expires_at > NOW())
            ORDER BY a.priority DESC, a.created_at DESC
            LIMIT 10
        `);

        res.json({
            announcements,
            count: announcements.length
        });

    } catch (error) {
        console.error('Announcements error:', error);
        res.status(500).json({ 
            error: 'Failed to fetch announcements',
            message: 'An error occurred while retrieving announcements.'
        });
    }
});

// ==========================================
// QUICK ACTIONS (Admin only)
// ==========================================

router.get('/quick-actions', [authenticateToken, requireRole('admin')], async (req, res) => {
    try {
        // Pending transactions
        const [pendingTransactions] = await pool.execute(
            'SELECT COUNT(*) as count FROM transactions WHERE status = "pending"'
        );

        // New customers today
        const [newCustomersToday] = await pool.execute(
            'SELECT COUNT(*) as count FROM customers WHERE DATE(created_at) = CURDATE()'
        );

        // Accounts needing review (very high or very low balances)
        const [accountsNeedingReview] = await pool.execute(`
            SELECT COUNT(*) as count FROM accounts 
            WHERE (balance > 100000 OR balance < 0) AND is_active = TRUE
        `);

        // Failed transactions today
        const [failedTransactions] = await pool.execute(
            'SELECT COUNT(*) as count FROM transactions WHERE status = "failed" AND DATE(created_at) = CURDATE()'
        );

        res.json({
            pendingTransactions: pendingTransactions[0].count,
            newCustomersToday: newCustomersToday[0].count,
            accountsNeedingReview: accountsNeedingReview[0].count,
            failedTransactions: failedTransactions[0].count,
            generatedAt: new Date().toISOString()
        });

    } catch (error) {
        console.error('Quick actions error:', error);
        res.status(500).json({ 
            error: 'Failed to fetch quick actions data',
            message: 'An error occurred while retrieving quick actions.'
        });
    }
});

// ==========================================
// EXPORT DATA (Admin/Manager only)
// ==========================================

router.get('/export/:type', [authenticateToken, requireRole(['admin', 'manager'])], async (req, res) => {
    try {
        const { type } = req.params;
        const format = req.query.format || 'json';
        
        let data = [];
        let filename = '';

        switch (type) {
            case 'transactions':
                const [transactions] = await pool.execute(`
                    SELECT 
                        t.transaction_id,
                        a.account_number,
                        CONCAT(c.first_name, ' ', c.last_name) as customer_name,
                        t.transaction_type,
                        t.amount,
                        t.description,
                        t.created_at,
                        t.status
                    FROM transactions t
                    JOIN accounts a ON t.account_id = a.id
                    JOIN customers c ON a.customer_id = c.id
                    ORDER BY t.created_at DESC
                    LIMIT 1000
                `);
                data = transactions;
                filename = `transactions_${new Date().toISOString().split('T')[0]}`;
                break;

            case 'customers':
                const [customers] = await pool.execute(`
                    SELECT 
                        customer_id,
                        first_name,
                        last_name,
                        email,
                        phone,
                        created_at,
                        is_active
                    FROM customers
                    ORDER BY created_at DESC
                `);
                data = customers;
                filename = `customers_${new Date().toISOString().split('T')[0]}`;
                break;

            case 'accounts':
                const [accounts] = await pool.execute(`
                    SELECT 
                        a.account_number,
                        CONCAT(c.first_name, ' ', c.last_name) as customer_name,
                        a.account_type,
                        a.balance,
                        a.interest_rate,
                        a.created_at,
                        a.is_active
                    FROM accounts a
                    JOIN customers c ON a.customer_id = c.id
                    ORDER BY a.created_at DESC
                `);
                data = accounts;
                filename = `accounts_${new Date().toISOString().split('T')[0]}`;
                break;

            default:
                return res.status(400).json({ 
                    error: 'Invalid export type',
                    validTypes: ['transactions', 'customers', 'accounts']
                });
        }

        if (format === 'csv') {
            // Convert to CSV (basic implementation)
            if (data.length === 0) {
                return res.status(404).json({ error: 'No data found' });
            }

            const headers = Object.keys(data[0]).join(',');
            const rows = data.map(row => Object.values(row).join(',')).join('\n');
            const csv = `${headers}\n${rows}`;

            res.setHeader('Content-Type', 'text/csv');
            res.setHeader('Content-Disposition', `attachment; filename="${filename}.csv"`);
            res.send(csv);
        } else {
            res.json({
                type,
                data,
                count: data.length,
                exportedAt: new Date().toISOString(),
                exportedBy: req.user.username
            });
        }

    } catch (error) {
        console.error('Export error:', error);
        res.status(500).json({ 
            error: 'Failed to export data',
            message: 'An error occurred while exporting data.'
        });
    }
});

module.exports = router;