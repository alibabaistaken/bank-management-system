// ==========================================
// TRANSACTION MANAGEMENT ROUTES
// ==========================================

const express = require('express');
const { body, validationResult, query } = require('express-validator');
const { pool } = require('../config/database');
const { authenticateToken, requireRole } = require('../middleware/auth');

const router = express.Router();

// ==========================================
// GET ALL TRANSACTIONS
// ==========================================

router.get('/', [
    authenticateToken,
    query('page').optional().isInt({ min: 1 }).withMessage('Page must be a positive integer'),
    query('limit').optional().isInt({ min: 1, max: 100 }).withMessage('Limit must be between 1 and 100'),
    query('search').optional().isLength({ max: 100 }).withMessage('Search term too long'),
    query('transaction_type').optional().isIn(['deposit', 'withdrawal', 'transfer', 'loan_payment', 'interest', 'fee', 'adjustment']).withMessage('Invalid transaction type'),
    query('status').optional().isIn(['pending', 'processing', 'completed', 'failed', 'cancelled', 'reversed']).withMessage('Invalid status'),
    query('account_id').optional().isNumeric().withMessage('Account ID must be numeric'),
    query('date_from').optional().isISO8601().withMessage('Invalid from date'),
    query('date_to').optional().isISO8601().withMessage('Invalid to date'),
    query('min_amount').optional().isFloat({ min: 0 }).withMessage('Minimum amount must be positive'),
    query('max_amount').optional().isFloat({ min: 0 }).withMessage('Maximum amount must be positive')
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
        const transactionType = req.query.transaction_type;
        const status = req.query.status;
        const accountId = req.query.account_id;
        const dateFrom = req.query.date_from;
        const dateTo = req.query.date_to;
        const minAmount = req.query.min_amount;
        const maxAmount = req.query.max_amount;

        // Build WHERE clause
        let whereClause = '1=1';
        let queryParams = [];

        if (search) {
            whereClause += ` AND (
                t.transaction_id LIKE ? OR 
                t.description LIKE ? OR
                t.reference_number LIKE ? OR
                a.account_number LIKE ? OR
                CONCAT(c.first_name, ' ', c.last_name) LIKE ?
            )`;
            const searchTerm = `%${search}%`;
            queryParams.push(searchTerm, searchTerm, searchTerm, searchTerm, searchTerm);
        }

        if (transactionType) {
            whereClause += ` AND t.transaction_type = ?`;
            queryParams.push(transactionType);
        }

        if (status) {
            whereClause += ` AND t.status = ?`;
            queryParams.push(status);
        }

        if (accountId) {
            whereClause += ` AND t.account_id = ?`;
            queryParams.push(accountId);
        }

        if (dateFrom) {
            whereClause += ` AND t.created_at >= ?`;
            queryParams.push(dateFrom);
        }

        if (dateTo) {
            whereClause += ` AND t.created_at <= ?`;
            queryParams.push(dateTo + ' 23:59:59');
        }

        if (minAmount) {
            whereClause += ` AND t.amount >= ?`;
            queryParams.push(minAmount);
        }

        if (maxAmount) {
            whereClause += ` AND t.amount <= ?`;
            queryParams.push(maxAmount);
        }

        // Get transactions with account and customer info
        const [transactions] = await pool.execute(`
            SELECT 
                t.id,
                t.transaction_id,
                t.transaction_type,
                t.amount,
                t.currency,
                t.balance_before,
                t.balance_after,
                t.description,
                t.reference_number,
                t.transaction_channel,
                t.location,
                t.fee_amount,
                t.status,
                t.created_at,
                t.processed_at,
                a.account_number,
                a.account_type,
                c.customer_id,
                CONCAT(c.first_name, ' ', c.last_name) as customer_name,
                ra.account_number as recipient_account_number,
                t.recipient_bank,
                u1.full_name as created_by_name,
                u2.full_name as processed_by_name
            FROM transactions t
            JOIN accounts a ON t.account_id = a.id
            JOIN customers c ON a.customer_id = c.id
            LEFT JOIN accounts ra ON t.recipient_account_id = ra.id
            LEFT JOIN users u1 ON t.created_by = u1.id
            LEFT JOIN users u2 ON t.processed_by = u2.id
            WHERE ${whereClause}
            ORDER BY t.created_at DESC
            LIMIT ? OFFSET ?
        `, [...queryParams, limit, offset]);

        // Get total count for pagination
        const [totalCount] = await pool.execute(`
            SELECT COUNT(DISTINCT t.id) as total 
            FROM transactions t
            JOIN accounts a ON t.account_id = a.id
            JOIN customers c ON a.customer_id = c.id
            WHERE ${whereClause}
        `, queryParams);

        // Calculate summary statistics for current filter
        const [summary] = await pool.execute(`
            SELECT 
                COUNT(*) as total_transactions,
                SUM(CASE WHEN t.transaction_type = 'deposit' THEN t.amount ELSE 0 END) as total_deposits,
                SUM(CASE WHEN t.transaction_type = 'withdrawal' THEN t.amount ELSE 0 END) as total_withdrawals,
                SUM(CASE WHEN t.transaction_type = 'transfer' THEN t.amount ELSE 0 END) as total_transfers,
                SUM(t.fee_amount) as total_fees,
                COUNT(CASE WHEN t.status = 'pending' THEN 1 END) as pending_count,
                COUNT(CASE WHEN t.status = 'failed' THEN 1 END) as failed_count
            FROM transactions t
            JOIN accounts a ON t.account_id = a.id
            JOIN customers c ON a.customer_id = c.id
            WHERE ${whereClause}
        `, queryParams);

        res.json({
            transactions,
            summary: summary[0],
            pagination: {
                page,
                limit,
                total: totalCount[0].total,
                totalPages: Math.ceil(totalCount[0].total / limit),
                hasNext: page < Math.ceil(totalCount[0].total / limit),
                hasPrev: page > 1
            },
            filters: {
                search,
                transaction_type: transactionType,
                status,
                account_id: accountId,
                date_from: dateFrom,
                date_to: dateTo,
                min_amount: minAmount,
                max_amount: maxAmount
            }
        });

    } catch (error) {
        console.error('Get transactions error:', error);
        res.status(500).json({ 
            error: 'Failed to fetch transactions',
            message: 'An error occurred while retrieving transaction data.'
        });
    }
});

// ==========================================
// GET TRANSACTION BY ID
// ==========================================

router.get('/:id', authenticateToken, async (req, res) => {
    try {
        const transactionId = req.params.id;

        // Get transaction details
        const [transactions] = await pool.execute(`
            SELECT 
                t.*,
                a.account_number,
                a.account_type,
                c.customer_id,
                CONCAT(c.first_name, ' ', c.last_name) as customer_name,
                c.email as customer_email,
                ra.account_number as recipient_account_number,
                CONCAT(rc.first_name, ' ', rc.last_name) as recipient_customer_name,
                u1.full_name as created_by_name,
                u2.full_name as processed_by_name
            FROM transactions t
            JOIN accounts a ON t.account_id = a.id
            JOIN customers c ON a.customer_id = c.id
            LEFT JOIN accounts ra ON t.recipient_account_id = ra.id
            LEFT JOIN customers rc ON ra.customer_id = rc.id
            LEFT JOIN users u1 ON t.created_by = u1.id
            LEFT JOIN users u2 ON t.processed_by = u2.id
            WHERE t.id = ? OR t.transaction_id = ?
        `, [transactionId, transactionId]);

        if (transactions.length === 0) {
            return res.status(404).json({ 
                error: 'Transaction not found',
                message: 'The requested transaction does not exist.'
            });
        }

        const transaction = transactions[0];

        // Get related transactions (if it's a transfer)
        let relatedTransactions = [];
        if (transaction.transaction_type === 'transfer' && transaction.recipient_account_id) {
            const [related] = await pool.execute(`
                SELECT 
                    transaction_id,
                    transaction_type,
                    amount,
                    status,
                    created_at
                FROM transactions 
                WHERE account_id = ? 
                AND transaction_type = 'deposit'
                AND ABS(TIMESTAMPDIFF(SECOND, created_at, ?)) <= 60
                AND amount = ?
                LIMIT 1
            `, [transaction.recipient_account_id, transaction.created_at, transaction.amount]);
            
            relatedTransactions = related;
        }

        res.json({
            transaction: {
                ...transaction,
                relatedTransactions
            }
        });

    } catch (error) {
        console.error('Get transaction error:', error);
        res.status(500).json({ 
            error: 'Failed to fetch transaction',
            message: 'An error occurred while retrieving transaction details.'
        });
    }
});

// ==========================================
// CREATE NEW TRANSACTION
// ==========================================

router.post('/', [
    authenticateToken,
    requireRole(['admin', 'manager', 'clerk']),
    body('account_id').isInt({ min: 1 }).withMessage('Valid account ID is required'),
    body('transaction_type').isIn(['deposit', 'withdrawal', 'transfer', 'loan_payment', 'interest', 'fee', 'adjustment']).withMessage('Invalid transaction type'),
    body('amount').isFloat({ min: 0.01 }).withMessage('Amount must be greater than 0'),
    body('description').notEmpty().isLength({ min: 5, max: 500 }).withMessage('Description must be 5-500 characters'),
    body('reference_number').optional().isLength({ max: 50 }).withMessage('Reference number too long'),
    body('recipient_account_id').optional().isInt({ min: 1 }).withMessage('Valid recipient account ID required for transfers'),
    body('recipient_account_number').optional().isLength({ max: 20 }).withMessage('Recipient account number too long'),
    body('recipient_bank').optional().isLength({ max: 100 }).withMessage('Recipient bank name too long'),
    body('transaction_channel').optional().isIn(['branch', 'atm', 'online', 'mobile', 'phone', 'check']).withMessage('Invalid transaction channel')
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
            account_id,
            transaction_type,
            amount,
            description,
            reference_number,
            recipient_account_id,
            recipient_account_number,
            recipient_bank,
            transaction_channel = 'branch'
        } = req.body;

        // Validate account exists and is active
        const [accounts] = await pool.execute(`
            SELECT 
                id, account_number, account_type, balance, available_balance,
                minimum_balance, overdraft_limit, account_status, is_active,
                customer_id
            FROM accounts 
            WHERE id = ?
        `, [account_id]);

        if (accounts.length === 0) {
            return res.status(404).json({ 
                error: 'Account not found',
                message: 'The specified account does not exist.'
            });
        }

        const account = accounts[0];

        if (!account.is_active || account.account_status !== 'active') {
            return res.status(400).json({ 
                error: 'Account not active',
                message: 'Cannot process transaction on inactive or frozen account.'
            });
        }

        // Validate recipient account for transfers
        let recipientAccount = null;
        if (transaction_type === 'transfer') {
            if (recipient_account_id) {
                const [recipients] = await pool.execute(`
                    SELECT id, account_number, account_status, is_active, customer_id
                    FROM accounts 
                    WHERE id = ?
                `, [recipient_account_id]);

                if (recipients.length === 0) {
                    return res.status(404).json({ 
                        error: 'Recipient account not found',
                        message: 'The specified recipient account does not exist.'
                    });
                }

                recipientAccount = recipients[0];

                if (!recipientAccount.is_active || recipientAccount.account_status !== 'active') {
                    return res.status(400).json({ 
                        error: 'Recipient account not active',
                        message: 'Cannot transfer to inactive or frozen account.'
                    });
                }

                if (account.customer_id === recipientAccount.customer_id) {
                    return res.status(400).json({ 
                        error: 'Same customer transfer',
                        message: 'Cannot transfer to account of the same customer. Use internal transfer.'
                    });
                }
            } else if (!recipient_account_number || !recipient_bank) {
                return res.status(400).json({ 
                    error: 'Recipient details required',
                    message: 'External transfers require recipient account number and bank name.'
                });
            }
        }

        // Calculate new balance
        let newBalance = parseFloat(account.balance);
        let balanceBefore = newBalance;

        if (transaction_type === 'deposit' || transaction_type === 'interest') {
            newBalance += parseFloat(amount);
        } else if (['withdrawal', 'transfer', 'loan_payment', 'fee'].includes(transaction_type)) {
            newBalance -= parseFloat(amount);
        } else if (transaction_type === 'adjustment') {
            // For adjustments, amount can be positive or negative
            newBalance += parseFloat(amount);
        }

        // Check balance constraints for debiting transactions
        if (['withdrawal', 'transfer', 'loan_payment', 'fee'].includes(transaction_type)) {
            const availableBalance = parseFloat(account.available_balance);
            const overdraftLimit = parseFloat(account.overdraft_limit) || 0;
            const effectiveLimit = availableBalance + overdraftLimit;

            if (amount > effectiveLimit) {
                return res.status(400).json({ 
                    error: 'Insufficient funds',
                    message: `Insufficient funds. Available: $${availableBalance.toFixed(2)}, Overdraft: $${overdraftLimit.toFixed(2)}`
                });
            }

            // Check minimum balance (unless it's a loan payment)
            if (transaction_type !== 'loan_payment' && newBalance < account.minimum_balance) {
                return res.status(400).json({ 
                    error: 'Minimum balance violation',
                    message: `Transaction would result in balance below minimum required ($${account.minimum_balance}).`
                });
            }
        }

        // Generate unique transaction ID
        const transactionId = `TXN${Date.now()}${Math.floor(Math.random() * 1000).toString().padStart(3, '0')}`;

        await pool.execute('START TRANSACTION');

        try {
            // Create transaction record
            const [transactionResult] = await pool.execute(`
                INSERT INTO transactions (
                    transaction_id, account_id, transaction_type, amount, 
                    balance_before, balance_after, description, reference_number,
                    recipient_account_id, recipient_account_number, recipient_bank,
                    transaction_channel, ip_address, user_agent,
                    created_by, processed_by, status
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `, [
                transactionId, account_id, transaction_type, amount,
                balanceBefore, newBalance, description, reference_number,
                recipient_account_id, recipient_account_number, recipient_bank,
                transaction_channel, req.ip, req.get('User-Agent'),
                req.user.id, req.user.id, 'completed'
            ]);

            // Update account balance
            await pool.execute(`
                UPDATE accounts 
                SET balance = ?, available_balance = ?, updated_at = CURRENT_TIMESTAMP
                WHERE id = ?
            `, [newBalance, newBalance, account_id]);

            // Handle transfer to internal account
            if (transaction_type === 'transfer' && recipientAccount) {
                const recipientTransactionId = `TXN${Date.now()}${Math.floor(Math.random() * 1000).toString().padStart(3, '0')}`;
                const recipientBalanceBefore = parseFloat(recipientAccount.balance || 0);
                const recipientNewBalance = recipientBalanceBefore + parseFloat(amount);

                // Create corresponding deposit transaction
                await pool.execute(`
                    INSERT INTO transactions (
                        transaction_id, account_id, transaction_type, amount, 
                        balance_before, balance_after, description, reference_number,
                        transaction_channel, created_by, processed_by, status
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                `, [
                    recipientTransactionId, recipient_account_id, 'deposit', amount,
                    recipientBalanceBefore, recipientNewBalance, 
                    `Transfer from ${account.account_number}`, reference_number,
                    transaction_channel, req.user.id, req.user.id, 'completed'
                ]);

                // Update recipient account balance
                await pool.execute(`
                    UPDATE accounts 
                    SET balance = ?, available_balance = ?, updated_at = CURRENT_TIMESTAMP
                    WHERE id = ?
                `, [recipientNewBalance, recipientNewBalance, recipient_account_id]);
            }

            await pool.execute('COMMIT');

            console.log(`💰 Transaction processed: ${transactionId} - ${transaction_type} $${amount} by ${req.user.username}`);

            res.status(201).json({
                message: 'Transaction processed successfully',
                transaction: {
                    id: transactionResult.insertId,
                    transaction_id: transactionId,
                    transaction_type,
                    amount: parseFloat(amount),
                    new_balance: newBalance,
                    status: 'completed'
                }
            });

        } catch (error) {
            await pool.execute('ROLLBACK');
            throw error;
        }

    } catch (error) {
        console.error('Create transaction error:', error);
        res.status(500).json({ 
            error: 'Failed to process transaction',
            message: 'An error occurred while processing the transaction.'
        });
    }
});

// ==========================================
// REVERSE TRANSACTION
// ==========================================

router.post('/:id/reverse', [
    authenticateToken,
    requireRole(['admin', 'manager']),
    body('reason').notEmpty().isLength({ min: 10, max: 255 }).withMessage('Reason must be 10-255 characters')
], async (req, res) => {
    try {
        const transactionId = req.params.id;
        const { reason } = req.body;

        // Get transaction details
        const [transactions] = await pool.execute(`
            SELECT 
                t.*,
                a.account_number,
                a.balance as current_balance
            FROM transactions t
            JOIN accounts a ON t.account_id = a.id
            WHERE t.id = ? OR t.transaction_id = ?
        `, [transactionId, transactionId]);

        if (transactions.length === 0) {
            return res.status(404).json({ 
                error: 'Transaction not found',
                message: 'The requested transaction does not exist.'
            });
        }

        const transaction = transactions[0];

        if (transaction.status !== 'completed') {
            return res.status(400).json({ 
                error: 'Cannot reverse transaction',
                message: 'Only completed transactions can be reversed.'
            });
        }

        // Check if transaction is already reversed
        const [existingReversal] = await pool.execute(`
            SELECT id FROM transactions 
            WHERE reference_number = ? AND transaction_type = 'adjustment' AND description LIKE '%reversal%'
        `, [transaction.transaction_id]);

        if (existingReversal.length > 0) {
            return res.status(400).json({ 
                error: 'Transaction already reversed',
                message: 'This transaction has already been reversed.'
            });
        }

        // Calculate reversal amount (opposite of original)
        let reversalAmount = parseFloat(transaction.amount);
        if (['deposit', 'interest'].includes(transaction.transaction_type)) {
            reversalAmount = -reversalAmount; // Reverse positive transactions
        }
        // For withdrawals, transfers, etc., the reversal amount remains positive (adds back to account)

        const newBalance = parseFloat(transaction.current_balance) + reversalAmount;
        const reversalTransactionId = `REV${Date.now()}${Math.floor(Math.random() * 1000).toString().padStart(3, '0')}`;

        await pool.execute('START TRANSACTION');

        try {
            // Create reversal transaction
            await pool.execute(`
                INSERT INTO transactions (
                    transaction_id, account_id, transaction_type, amount, 
                    balance_before, balance_after, description, reference_number,
                    transaction_channel, created_by, processed_by, status
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `, [
                reversalTransactionId, transaction.account_id, 'adjustment', Math.abs(reversalAmount),
                transaction.current_balance, newBalance,
                `Reversal of transaction ${transaction.transaction_id} - ${reason}`,
                transaction.transaction_id, 'branch', req.user.id, req.user.id, 'completed'
            ]);

            // Update account balance
            await pool.execute(`
                UPDATE accounts 
                SET balance = ?, available_balance = ?, updated_at = CURRENT_TIMESTAMP
                WHERE id = ?
            `, [newBalance, newBalance, transaction.account_id]);

            // Mark original transaction as reversed
            await pool.execute(`
                UPDATE transactions 
                SET status = 'reversed', updated_at = CURRENT_TIMESTAMP
                WHERE id = ?
            `, [transaction.id]);

            await pool.execute('COMMIT');

            console.log(`🔄 Transaction reversed: ${transaction.transaction_id} by ${req.user.username} - Reason: ${reason}`);

            res.json({
                message: 'Transaction reversed successfully',
                original_transaction: transaction.transaction_id,
                reversal_transaction: reversalTransactionId,
                new_balance: newBalance
            });

        } catch (error) {
            await pool.execute('ROLLBACK');
            throw error;
        }

    } catch (error) {
        console.error('Reverse transaction error:', error);
        res.status(500).json({ 
            error: 'Failed to reverse transaction',
            message: 'An error occurred while reversing the transaction.'
        });
    }
});

// ==========================================
// TRANSACTION ANALYTICS
// ==========================================

router.get('/analytics/summary', [
    authenticateToken,
    query('period').optional().isIn(['today', 'week', 'month', 'quarter', 'year']).withMessage('Invalid period'),
    query('account_type').optional().isIn(['savings', 'checking', 'business', 'loan', 'investment']).withMessage('Invalid account type')
], async (req, res) => {
    try {
        const period = req.query.period || 'month';
        const accountType = req.query.account_type;

        // Define date ranges
        let dateCondition = '';
        switch (period) {
            case 'today':
                dateCondition = 'DATE(t.created_at) = CURDATE()';
                break;
            case 'week':
                dateCondition = 't.created_at >= DATE_SUB(NOW(), INTERVAL 1 WEEK)';
                break;
            case 'month':
                dateCondition = 't.created_at >= DATE_SUB(NOW(), INTERVAL 1 MONTH)';
                break;
            case 'quarter':
                dateCondition = 't.created_at >= DATE_SUB(NOW(), INTERVAL 3 MONTH)';
                break;
            case 'year':
                dateCondition = 't.created_at >= DATE_SUB(NOW(), INTERVAL 1 YEAR)';
                break;
        }

        let accountTypeCondition = '';
        let queryParams = [];
        if (accountType) {
            accountTypeCondition = 'AND a.account_type = ?';
            queryParams.push(accountType);
        }

        // Get transaction summary
        const [summary] = await pool.execute(`
            SELECT 
                COUNT(*) as total_transactions,
                COUNT(CASE WHEN t.transaction_type = 'deposit' THEN 1 END) as total_deposits_count,
                COUNT(CASE WHEN t.transaction_type = 'withdrawal' THEN 1 END) as total_withdrawals_count,
                COUNT(CASE WHEN t.transaction_type = 'transfer' THEN 1 END) as total_transfers_count,
                SUM(CASE WHEN t.transaction_type = 'deposit' THEN t.amount ELSE 0 END) as total_deposits_amount,
                SUM(CASE WHEN t.transaction_type = 'withdrawal' THEN t.amount ELSE 0 END) as total_withdrawals_amount,
                SUM(CASE WHEN t.transaction_type = 'transfer' THEN t.amount ELSE 0 END) as total_transfers_amount,
                SUM(t.fee_amount) as total_fees,
                AVG(t.amount) as average_transaction_amount,
                COUNT(CASE WHEN t.status = 'failed' THEN 1 END) as failed_transactions,
                COUNT(CASE WHEN t.status = 'pending' THEN 1 END) as pending_transactions
            FROM transactions t
            JOIN accounts a ON t.account_id = a.id
            WHERE ${dateCondition} ${accountTypeCondition}
        `, queryParams);

        // Get daily transaction volume
        const [dailyVolume] = await pool.execute(`
            SELECT 
                DATE(t.created_at) as date,
                COUNT(*) as transaction_count,
                SUM(t.amount) as total_amount
            FROM transactions t
            JOIN accounts a ON t.account_id = a.id
            WHERE ${dateCondition} ${accountTypeCondition}
            GROUP BY DATE(t.created_at)
            ORDER BY date DESC
            LIMIT 30
        `, queryParams);

        // Get transaction type distribution
        const [typeDistribution] = await pool.execute(`
            SELECT 
                t.transaction_type,
                COUNT(*) as count,
                SUM(t.amount) as total_amount,
                AVG(t.amount) as avg_amount
            FROM transactions t
            JOIN accounts a ON t.account_id = a.id
            WHERE ${dateCondition} ${accountTypeCondition}
            GROUP BY t.transaction_type
            ORDER BY total_amount DESC
        `, queryParams);

        // Get hourly distribution
        const [hourlyDistribution] = await pool.execute(`
            SELECT 
                HOUR(t.created_at) as hour,
                COUNT(*) as count
            FROM transactions t
            JOIN accounts a ON t.account_id = a.id
            WHERE ${dateCondition} ${accountTypeCondition}
            GROUP BY HOUR(t.created_at)
            ORDER BY hour
        `, queryParams);

        res.json({
            period,
            account_type: accountType,
            summary: summary[0],
            dailyVolume,
            typeDistribution,
            hourlyDistribution,
            generatedAt: new Date().toISOString()
        });

    } catch (error) {
        console.error('Transaction analytics error:', error);
        res.status(500).json({ 
            error: 'Failed to generate analytics',
            message: 'An error occurred while generating transaction analytics.'
        });
    }
});

// ==========================================
// EXPORT TRANSACTIONS
// ==========================================

router.get('/export/csv', [
    authenticateToken,
    requireRole(['admin', 'manager']),
    query('date_from').optional().isISO8601().withMessage('Invalid from date'),
    query('date_to').optional().isISO8601().withMessage('Invalid to date'),
    query('account_id').optional().isNumeric().withMessage('Account ID must be numeric'),
    query('transaction_type').optional().isIn(['deposit', 'withdrawal', 'transfer', 'loan_payment', 'interest', 'fee', 'adjustment']).withMessage('Invalid transaction type')
], async (req, res) => {
    try {
        const dateFrom = req.query.date_from || '1900-01-01';
        const dateTo = req.query.date_to || '2099-12-31';
        const accountId = req.query.account_id;
        const transactionType = req.query.transaction_type;

        let whereClause = 't.created_at BETWEEN ? AND ?';
        let queryParams = [dateFrom, dateTo + ' 23:59:59'];

        if (accountId) {
            whereClause += ' AND t.account_id = ?';
            queryParams.push(accountId);
        }

        if (transactionType) {
            whereClause += ' AND t.transaction_type = ?';
            queryParams.push(transactionType);
        }

        const [transactions] = await pool.execute(`
            SELECT 
                t.transaction_id,
                a.account_number,
                CONCAT(c.first_name, ' ', c.last_name) as customer_name,
                t.transaction_type,
                t.amount,
                t.currency,
                t.balance_before,
                t.balance_after,
                t.description,
                t.reference_number,
                t.transaction_channel,
                t.status,
                t.created_at,
                t.processed_at
            FROM transactions t
            JOIN accounts a ON t.account_id = a.id
            JOIN customers c ON a.customer_id = c.id
            WHERE ${whereClause}
            ORDER BY t.created_at DESC
            LIMIT 10000
        `, queryParams);

        if (transactions.length === 0) {
            return res.status(404).json({ 
                error: 'No data found',
                message: 'No transactions found for the specified criteria.'
            });
        }

        // Convert to CSV
        const headers = [
            'Transaction ID', 'Account Number', 'Customer Name', 'Type', 'Amount', 
            'Currency', 'Balance Before', 'Balance After', 'Description', 
            'Reference Number', 'Channel', 'Status', 'Created At', 'Processed At'
        ];

        const csvRows = [headers.join(',')];

        transactions.forEach(transaction => {
            const row = [
                transaction.transaction_id,
                transaction.account_number,
                `"${transaction.customer_name}"`,
                transaction.transaction_type,
                transaction.amount,
                transaction.currency,
                transaction.balance_before,
                transaction.balance_after,
                `"${transaction.description || ''}"`,
                transaction.reference_number || '',
                transaction.transaction_channel,
                transaction.status,
                transaction.created_at,
                transaction.processed_at || ''
            ];
            csvRows.push(row.join(','));
        });

        const csv = csvRows.join('\n');
        const filename = `transactions_${dateFrom}_to_${dateTo}.csv`;

        res.setHeader('Content-Type', 'text/csv');
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.send(csv);

        console.log(`📊 Transaction export: ${transactions.length} records by ${req.user.username}`);

    } catch (error) {
        console.error('Export transactions error:', error);
        res.status(500).json({ 
            error: 'Failed to export transactions',
            message: 'An error occurred while exporting transaction data.'
        });
    }
});

module.exports = router;