// ==========================================
// ACCOUNT MANAGEMENT ROUTES
// ==========================================

const express = require('express');
const { body, validationResult, query } = require('express-validator');
const { pool } = require('../config/database');
const { authenticateToken, requireRole } = require('../middleware/auth');

const router = express.Router();

// ==========================================
// GET ALL ACCOUNTS
// ==========================================

router.get('/', [
    authenticateToken,
    query('page').optional().isInt({ min: 1 }).withMessage('Page must be a positive integer'),
    query('limit').optional().isInt({ min: 1, max: 100 }).withMessage('Limit must be between 1 and 100'),
    query('search').optional().isLength({ max: 100 }).withMessage('Search term too long'),
    query('account_type').optional().isIn(['savings', 'checking', 'business', 'loan', 'investment']).withMessage('Invalid account type'),
    query('status').optional().isIn(['active', 'frozen', 'closed', 'suspended', 'all']).withMessage('Invalid status filter'),
    query('customer_id').optional().isNumeric().withMessage('Customer ID must be numeric')
], async (req, res) => {
    try {
        // Validate request
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).json({ 
                error: 'Validation failed',
                errors: errors.array() 
            });
        }

        const page = parseInt(req.query.page) || 1;
        const limit = parseInt(req.query.limit) || 20;
        const offset = (page - 1) * limit;
        const search = req.query.search || '';
        const accountType = req.query.account_type;
        const status = req.query.status || 'all';
        const customerId = req.query.customer_id;

        // Build WHERE clause
        let whereClause = '1=1';
        let queryParams = [];

        if (search) {
            whereClause += ` AND (
                a.account_number LIKE ? OR 
                a.account_name LIKE ? OR
                CONCAT(c.first_name, ' ', c.last_name) LIKE ? OR
                c.customer_id LIKE ?
            )`;
            const searchTerm = `%${search}%`;
            queryParams.push(searchTerm, searchTerm, searchTerm, searchTerm);
        }

        if (accountType) {
            whereClause += ` AND a.account_type = ?`;
            queryParams.push(accountType);
        }

        if (status !== 'all') {
            if (status === 'active') {
                whereClause += ` AND a.is_active = TRUE AND a.account_status = 'active'`;
            } else {
                whereClause += ` AND a.account_status = ?`;
                queryParams.push(status);
            }
        }

        if (customerId) {
            whereClause += ` AND a.customer_id = ?`;
            queryParams.push(customerId);
        }

        // Get accounts with customer info
        const [accounts] = await pool.execute(`
            SELECT 
                a.id,
                a.account_number,
                a.account_name,
                a.account_type,
                a.balance,
                a.available_balance,
                a.interest_rate,
                a.minimum_balance,
                a.account_status,
                a.opening_date,
                a.created_at,
                a.is_active,
                c.customer_id,
                CONCAT(c.first_name, ' ', c.last_name) as customer_name,
                c.email as customer_email,
                c.kyc_status,
                COUNT(t.id) as transaction_count,
                MAX(t.created_at) as last_transaction_date
            FROM accounts a
            JOIN customers c ON a.customer_id = c.id
            LEFT JOIN transactions t ON a.id = t.account_id
            WHERE ${whereClause}
            GROUP BY a.id
            ORDER BY a.created_at DESC
            LIMIT ? OFFSET ?
        `, [...queryParams, limit, offset]);

        // Get total count for pagination
        const [totalCount] = await pool.execute(`
            SELECT COUNT(DISTINCT a.id) as total 
            FROM accounts a
            JOIN customers c ON a.customer_id = c.id
            WHERE ${whereClause}
        `, queryParams);

        res.json({
            accounts,
            pagination: {
                page,
                limit,
                total: totalCount[0].total,
                totalPages: Math.ceil(totalCount[0].total / limit),
                hasNext: page < Math.ceil(totalCount[0].total / limit),
                hasPrev: page > 1
            }
        });

    } catch (error) {
        console.error('Get accounts error:', error);
        res.status(500).json({ 
            error: 'Failed to fetch accounts',
            message: 'An error occurred while retrieving account data.'
        });
    }
});

// ==========================================
// GET ACCOUNT BY ID
// ==========================================

router.get('/:id', authenticateToken, async (req, res) => {
    try {
        const accountId = req.params.id;

        // Get account details
        const [accounts] = await pool.execute(`
            SELECT 
                a.*,
                c.customer_id,
                CONCAT(c.first_name, ' ', c.last_name) as customer_name,
                c.email as customer_email,
                c.phone as customer_phone,
                c.kyc_status,
                u.full_name as created_by_name
            FROM accounts a
            JOIN customers c ON a.customer_id = c.id
            LEFT JOIN users u ON a.created_by = u.id
            WHERE a.id = ? OR a.account_number = ?
        `, [accountId, accountId]);

        if (accounts.length === 0) {
            return res.status(404).json({ 
                error: 'Account not found',
                message: 'The requested account does not exist.'
            });
        }

        const account = accounts[0];

        // Get recent transactions
        const [transactions] = await pool.execute(`
            SELECT 
                transaction_id,
                transaction_type,
                amount,
                balance_before,
                balance_after,
                description,
                transaction_channel,
                status,
                created_at
            FROM transactions 
            WHERE account_id = ?
            ORDER BY created_at DESC
            LIMIT 20
        `, [account.id]);

        // Get account holds
        const [holds] = await pool.execute(`
            SELECT 
                id,
                hold_type,
                amount,
                reason,
                reference_number,
                expires_at,
                created_at,
                is_active
            FROM account_holds 
            WHERE account_id = ? AND is_active = TRUE
            ORDER BY created_at DESC
        `, [account.id]);

        res.json({
            account: {
                ...account,
                recentTransactions: transactions,
                activeHolds: holds,
                totalHolds: holds.reduce((sum, hold) => sum + parseFloat(hold.amount), 0)
            }
        });

    } catch (error) {
        console.error('Get account error:', error);
        res.status(500).json({ 
            error: 'Failed to fetch account',
            message: 'An error occurred while retrieving account details.'
        });
    }
});

// ==========================================
// CREATE NEW ACCOUNT
// ==========================================

router.post('/', [
    authenticateToken,
    requireRole(['admin', 'manager']),
    body('customer_id').isInt({ min: 1 }).withMessage('Valid customer ID is required'),
    body('account_type').isIn(['savings', 'checking', 'business', 'loan', 'investment']).withMessage('Invalid account type'),
    body('account_name').optional().isLength({ min: 2, max: 100 }).withMessage('Account name must be 2-100 characters'),
    body('initial_deposit').optional().isFloat({ min: 0 }).withMessage('Initial deposit must be a positive number'),
    body('interest_rate').optional().isFloat({ min: 0, max: 100 }).withMessage('Interest rate must be between 0 and 100'),
    body('minimum_balance').optional().isFloat({ min: 0 }).withMessage('Minimum balance must be positive'),
    body('overdraft_limit').optional().isFloat({ min: 0 }).withMessage('Overdraft limit must be positive')
], async (req, res) => {
    try {
        // Validate request
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).json({ 
                error: 'Validation failed',
                errors: errors.array() 
            });
        }

        const {
            customer_id,
            account_type,
            account_name,
            initial_deposit = 0,
            interest_rate = 0,
            minimum_balance = 0,
            overdraft_limit = 0
        } = req.body;

        // Verify customer exists and is active
        const [customers] = await pool.execute(
            'SELECT id, customer_id, first_name, last_name, kyc_status, is_active FROM customers WHERE id = ?',
            [customer_id]
        );

        if (customers.length === 0) {
            return res.status(404).json({ 
                error: 'Customer not found',
                message: 'The specified customer does not exist.'
            });
        }

        const customer = customers[0];

        if (!customer.is_active) {
            return res.status(400).json({ 
                error: 'Customer inactive',
                message: 'Cannot create account for an inactive customer.'
            });
        }

        if (customer.kyc_status !== 'verified') {
            return res.status(400).json({ 
                error: 'KYC not verified',
                message: 'Customer KYC must be verified before creating an account.'
            });
        }

        // Generate unique account number
        const accountPrefix = 'ACC';
        const [maxAccount] = await pool.execute(
            'SELECT account_number FROM accounts WHERE account_number LIKE ? ORDER BY account_number DESC LIMIT 1',
            [`${accountPrefix}-%`]
        );

        let nextNumber = 100001;
        if (maxAccount.length > 0) {
            const lastNumber = parseInt(maxAccount[0].account_number.split('-')[1]);
            nextNumber = lastNumber + 1;
        }

        const account_number = `${accountPrefix}-${nextNumber}`;

        // Set default values based on account type
        let defaultInterestRate = interest_rate;
        let defaultMinimumBalance = minimum_balance;

        switch (account_type) {
            case 'savings':
                defaultInterestRate = interest_rate || 2.5;
                defaultMinimumBalance = minimum_balance || 100;
                break;
            case 'checking':
                defaultInterestRate = interest_rate || 0.5;
                defaultMinimumBalance = minimum_balance || 25;
                break;
            case 'business':
                defaultInterestRate = interest_rate || 1.5;
                defaultMinimumBalance = minimum_balance || 1000;
                break;
            case 'loan':
                defaultInterestRate = interest_rate || 8.5;
                defaultMinimumBalance = 0;
                break;
            case 'investment':
                defaultInterestRate = interest_rate || 0;
                defaultMinimumBalance = minimum_balance || 5000;
                break;
        }

        // Validate minimum deposit requirement
        if (initial_deposit < defaultMinimumBalance) {
            return res.status(400).json({ 
                error: 'Insufficient initial deposit',
                message: `Minimum initial deposit for ${account_type} account is $${defaultMinimumBalance}.`
            });
        }

        await pool.execute('START TRANSACTION');

        try {
            // Create account
            const [accountResult] = await pool.execute(`
                INSERT INTO accounts (
                    account_number, customer_id, account_type, account_name,
                    balance, available_balance, interest_rate, minimum_balance,
                    overdraft_limit, created_by
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `, [
                account_number, customer_id, account_type, account_name,
                initial_deposit, initial_deposit, defaultInterestRate, defaultMinimumBalance,
                overdraft_limit, req.user.id
            ]);

            const accountId = accountResult.insertId;

            // Create initial deposit transaction if amount > 0
            if (initial_deposit > 0) {
                const transactionId = `TXN${Date.now()}${Math.floor(Math.random() * 1000).toString().padStart(3, '0')}`;
                
                await pool.execute(`
                    INSERT INTO transactions (
                        transaction_id, account_id, transaction_type, amount,
                        balance_before, balance_after, description, transaction_channel,
                        created_by, status
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                `, [
                    transactionId, accountId, 'deposit', initial_deposit,
                    0, initial_deposit, 'Initial account opening deposit', 'branch',
                    req.user.id, 'completed'
                ]);
            }

            await pool.execute('COMMIT');

            console.log(`✅ Account created: ${account_number} for customer ${customer.customer_id} by ${req.user.username}`);

            res.status(201).json({
                message: 'Account created successfully',
                account: {
                    id: accountId,
                    account_number,
                    account_type,
                    customer_name: `${customer.first_name} ${customer.last_name}`,
                    initial_balance: initial_deposit
                }
            });

        } catch (error) {
            await pool.execute('ROLLBACK');
            throw error;
        }

    } catch (error) {
        console.error('Create account error:', error);
        res.status(500).json({ 
            error: 'Failed to create account',
            message: 'An error occurred while creating the account.'
        });
    }
});

// ==========================================
// UPDATE ACCOUNT
// ==========================================

router.put('/:id', [
    authenticateToken,
    requireRole(['admin', 'manager']),
    body('account_name').optional().isLength({ min: 2, max: 100 }).withMessage('Account name must be 2-100 characters'),
    body('interest_rate').optional().isFloat({ min: 0, max: 100 }).withMessage('Interest rate must be between 0 and 100'),
    body('minimum_balance').optional().isFloat({ min: 0 }).withMessage('Minimum balance must be positive'),
    body('overdraft_limit').optional().isFloat({ min: 0 }).withMessage('Overdraft limit must be positive'),
    body('account_status').optional().isIn(['active', 'frozen', 'closed', 'suspended']).withMessage('Invalid account status')
], async (req, res) => {
    try {
        // Validate request
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).json({ 
                error: 'Validation failed',
                errors: errors.array() 
            });
        }

        const accountId = req.params.id;
        const updates = req.body;

        // Check if account exists
        const [existing] = await pool.execute(
            'SELECT id, account_number, account_status FROM accounts WHERE id = ? OR account_number = ?',
            [accountId, accountId]
        );

        if (existing.length === 0) {
            return res.status(404).json({ 
                error: 'Account not found',
                message: 'The requested account does not exist.'
            });
        }

        const account = existing[0];

        // Build dynamic update query
        const allowedFields = [
            'account_name', 'interest_rate', 'minimum_balance', 
            'overdraft_limit', 'account_status'
        ];

        const updateFields = [];
        const updateValues = [];

        Object.keys(updates).forEach(key => {
            if (allowedFields.includes(key) && updates[key] !== undefined) {
                updateFields.push(`${key} = ?`);
                updateValues.push(updates[key]);
            }
        });

        if (updateFields.length === 0) {
            return res.status(400).json({ 
                error: 'No valid fields to update',
                message: 'Please provide at least one valid field to update.'
            });
        }

        // Add updated_at
        updateFields.push('updated_at = CURRENT_TIMESTAMP');

        // Handle account status changes
        if (updates.account_status && updates.account_status !== account.account_status) {
            if (updates.account_status === 'closed') {
                updateFields.push('is_active = FALSE');
                updateFields.push('closing_date = CURDATE()');
            } else if (account.account_status === 'closed') {
                // Reactivating a closed account
                updateFields.push('is_active = TRUE');
                updateFields.push('closing_date = NULL');
            }
        }

        // Execute update
        await pool.execute(`
            UPDATE accounts 
            SET ${updateFields.join(', ')}
            WHERE id = ?
        `, [...updateValues, account.id]);

        console.log(`📝 Account updated: ${account.account_number} by ${req.user.username}`);

        res.json({
            message: 'Account updated successfully',
            account_number: account.account_number
        });

    } catch (error) {
        console.error('Update account error:', error);
        res.status(500).json({ 
            error: 'Failed to update account',
            message: 'An error occurred while updating the account.'
        });
    }
});

// ==========================================
// FREEZE/UNFREEZE ACCOUNT
// ==========================================

router.patch('/:id/freeze', [
    authenticateToken,
    requireRole(['admin', 'manager']),
    body('reason').optional().isLength({ max: 255 }).withMessage('Reason too long'),
    body('action').isIn(['freeze', 'unfreeze']).withMessage('Action must be freeze or unfreeze')
], async (req, res) => {
    try {
        const accountId = req.params.id;
        const { action, reason } = req.body;

        // Check if account exists
        const [existing] = await pool.execute(
            'SELECT id, account_number, account_status FROM accounts WHERE id = ? OR account_number = ?',
            [accountId, accountId]
        );

        if (existing.length === 0) {
            return res.status(404).json({ 
                error: 'Account not found',
                message: 'The requested account does not exist.'
            });
        }

        const account = existing[0];

        if (action === 'freeze') {
            if (account.account_status === 'frozen') {
                return res.status(400).json({ 
                    error: 'Account already frozen',
                    message: 'This account is already frozen.'
                });
            }

            await pool.execute(`
                UPDATE accounts 
                SET account_status = 'frozen', updated_at = CURRENT_TIMESTAMP
                WHERE id = ?
            `, [account.id]);

            console.log(`🧊 Account frozen: ${account.account_number} by ${req.user.username} - Reason: ${reason || 'Not specified'}`);

            res.json({
                message: 'Account frozen successfully',
                account_number: account.account_number,
                action: 'frozen'
            });

        } else { // unfreeze
            if (account.account_status !== 'frozen') {
                return res.status(400).json({ 
                    error: 'Account not frozen',
                    message: 'This account is not currently frozen.'
                });
            }

            await pool.execute(`
                UPDATE accounts 
                SET account_status = 'active', updated_at = CURRENT_TIMESTAMP
                WHERE id = ?
            `, [account.id]);

            console.log(`🔓 Account unfrozen: ${account.account_number} by ${req.user.username}`);

            res.json({
                message: 'Account unfrozen successfully',
                account_number: account.account_number,
                action: 'unfrozen'
            });
        }

    } catch (error) {
        console.error('Freeze/unfreeze account error:', error);
        res.status(500).json({ 
            error: 'Failed to update account status',
            message: 'An error occurred while updating the account status.'
        });
    }
});

// ==========================================
// GET ACCOUNT BALANCE
// ==========================================

router.get('/:id/balance', authenticateToken, async (req, res) => {
    try {
        const accountId = req.params.id;

        const [accounts] = await pool.execute(`
            SELECT 
                account_number,
                account_type,
                balance,
                available_balance,
                currency,
                account_status,
                updated_at
            FROM accounts 
            WHERE id = ? OR account_number = ?
        `, [accountId, accountId]);

        if (accounts.length === 0) {
            return res.status(404).json({ 
                error: 'Account not found',
                message: 'The requested account does not exist.'
            });
        }

        const account = accounts[0];

        // Get pending transactions that might affect balance
        const [pendingTransactions] = await pool.execute(`
            SELECT COUNT(*) as count, COALESCE(SUM(amount), 0) as total_amount
            FROM transactions 
            WHERE account_id = (SELECT id FROM accounts WHERE account_number = ?) 
            AND status = 'pending'
        `, [account.account_number]);

        res.json({
            account_number: account.account_number,
            account_type: account.account_type,
            balance: parseFloat(account.balance),
            available_balance: parseFloat(account.available_balance),
            currency: account.currency,
            account_status: account.account_status,
            pending_transactions: {
                count: pendingTransactions[0].count,
                total_amount: parseFloat(pendingTransactions[0].total_amount)
            },
            last_updated: account.updated_at
        });

    } catch (error) {
        console.error('Get account balance error:', error);
        res.status(500).json({ 
            error: 'Failed to fetch account balance',
            message: 'An error occurred while retrieving the account balance.'
        });
    }
});

// ==========================================
// ACCOUNT STATISTICS
// ==========================================

router.get('/stats/overview', authenticateToken, async (req, res) => {
    try {
        // Get account statistics
        const [stats] = await pool.execute(`
            SELECT 
                COUNT(*) as total_accounts,
                COUNT(CASE WHEN is_active = TRUE THEN 1 END) as active_accounts,
                COUNT(CASE WHEN account_status = 'frozen' THEN 1 END) as frozen_accounts,
                COUNT(CASE WHEN account_status = 'closed' THEN 1 END) as closed_accounts,
                SUM(CASE WHEN account_type != 'loan' AND is_active = TRUE THEN balance ELSE 0 END) as total_deposits,
                SUM(CASE WHEN account_type = 'loan' AND is_active = TRUE THEN ABS(balance) ELSE 0 END) as total_loans,
                AVG(CASE WHEN account_type != 'loan' AND is_active = TRUE THEN balance END) as avg_balance
            FROM accounts
        `);

        // Get accounts by type
        const [accountTypes] = await pool.execute(`
            SELECT 
                account_type,
                COUNT(*) as count,
                SUM(balance) as total_balance,
                AVG(balance) as avg_balance
            FROM accounts 
            WHERE is_active = TRUE
            GROUP BY account_type
        `);

        // Get account creation trend (last 12 months)
        const [creationTrend] = await pool.execute(`
            SELECT 
                DATE_FORMAT(created_at, '%Y-%m') as month,
                COUNT(*) as accounts_created
            FROM accounts
            WHERE created_at >= DATE_SUB(NOW(), INTERVAL 12 MONTH)
            GROUP BY DATE_FORMAT(created_at, '%Y-%m')
            ORDER BY month
        `);

        res.json({
            overview: stats[0],
            accountTypes,
            creationTrend,
            generatedAt: new Date().toISOString()
        });

    } catch (error) {
        console.error('Account stats error:', error);
        res.status(500).json({ 
            error: 'Failed to fetch account statistics',
            message: 'An error occurred while retrieving account statistics.'
        });
    }
});

// ==========================================
// BULK ACCOUNT OPERATIONS
// ==========================================

router.post('/bulk/status-update', [
    authenticateToken,
    requireRole(['admin']),
    body('account_ids').isArray({ min: 1 }).withMessage('Account IDs array is required'),
    body('account_ids.*').isInt({ min: 1 }).withMessage('Each account ID must be a positive integer'),
    body('status').isIn(['active', 'frozen', 'suspended']).withMessage('Invalid status'),
    body('reason').optional().isLength({ max: 255 }).withMessage('Reason too long')
], async (req, res) => {
    try {
        // Validate request
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).json({ 
                error: 'Validation failed',
                errors: errors.array() 
            });
        }

        const { account_ids, status, reason } = req.body;

        if (account_ids.length > 50) {
            return res.status(400).json({ 
                error: 'Too many accounts',
                message: 'Cannot update more than 50 accounts at once.'
            });
        }

        // Verify all accounts exist
        const placeholders = account_ids.map(() => '?').join(',');
        const [existingAccounts] = await pool.execute(
            `SELECT id, account_number FROM accounts WHERE id IN (${placeholders})`,
            account_ids
        );

        if (existingAccounts.length !== account_ids.length) {
            return res.status(400).json({ 
                error: 'Some accounts not found',
                message: 'One or more specified accounts do not exist.'
            });
        }

        // Update accounts
        await pool.execute(`
            UPDATE accounts 
            SET account_status = ?, updated_at = CURRENT_TIMESTAMP
            WHERE id IN (${placeholders})
        `, [status, ...account_ids]);

        console.log(`📊 Bulk status update: ${account_ids.length} accounts set to ${status} by ${req.user.username}`);

        res.json({
            message: `Successfully updated ${account_ids.length} accounts to ${status}`,
            updated_accounts: existingAccounts.map(acc => acc.account_number),
            status
        });

    } catch (error) {
        console.error('Bulk account update error:', error);
        res.status(500).json({ 
            error: 'Failed to update accounts',
            message: 'An error occurred while updating the accounts.'
        });
    }
});

module.exports = router;