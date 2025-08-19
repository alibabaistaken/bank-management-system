// ==========================================
// CUSTOMER MANAGEMENT ROUTES
// ==========================================

const express = require('express');
const { body, validationResult, query } = require('express-validator');
const { pool } = require('../config/database');
const { authenticateToken, requireRole } = require('../middleware/auth');

const router = express.Router();

// ==========================================
// GET ALL CUSTOMERS
// ==========================================

router.get('/', [
    authenticateToken,
    query('page').optional().isInt({ min: 1 }).withMessage('Page must be a positive integer'),
    query('limit').optional().isInt({ min: 1, max: 100 }).withMessage('Limit must be between 1 and 100'),
    query('search').optional().isLength({ max: 100 }).withMessage('Search term too long'),
    query('status').optional().isIn(['active', 'inactive', 'all']).withMessage('Invalid status filter')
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
        const limit = parseInt(req.query.limit) || 10;
        const offset = (page - 1) * limit;
        const search = req.query.search || '';
        const status = req.query.status || 'all';

        // Build WHERE clause
        let whereClause = '1=1';
        let queryParams = [];

        if (search) {
            whereClause += ` AND (
                first_name LIKE ? OR 
                last_name LIKE ? OR 
                email LIKE ? OR 
                customer_id LIKE ? OR
                phone LIKE ?
            )`;
            const searchTerm = `%${search}%`;
            queryParams.push(searchTerm, searchTerm, searchTerm, searchTerm, searchTerm);
        }

        if (status !== 'all') {
            whereClause += ` AND is_active = ?`;
            queryParams.push(status === 'active');
        }

        // Get customers with pagination
        const [customers] = await pool.execute(`
            SELECT 
                c.id,
                c.customer_id,
                c.first_name,
                c.last_name,
                c.email,
                c.phone,
                c.address,
                c.city,
                c.state,
                c.date_of_birth,
                c.identification_type,
                c.identification_number,
                c.occupation,
                c.annual_income,
                c.kyc_status,
                c.risk_level,
                c.created_at,
                c.is_active,
                COUNT(DISTINCT a.id) as account_count,
                COALESCE(SUM(CASE WHEN a.account_type != 'loan' THEN a.balance ELSE 0 END), 0) as total_balance
            FROM customers c
            LEFT JOIN accounts a ON c.id = a.customer_id AND a.is_active = TRUE
            WHERE ${whereClause}
            GROUP BY c.id
            ORDER BY c.created_at DESC
            LIMIT ? OFFSET ?
        `, [...queryParams, limit, offset]);

        // Get total count for pagination
        const [totalCount] = await pool.execute(`
            SELECT COUNT(DISTINCT c.id) as total 
            FROM customers c 
            WHERE ${whereClause}
        `, queryParams);

        res.json({
            customers,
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
        console.error('Get customers error:', error);
        res.status(500).json({ 
            error: 'Failed to fetch customers',
            message: 'An error occurred while retrieving customer data.'
        });
    }
});

// ==========================================
// GET CUSTOMER BY ID
// ==========================================

router.get('/:id', authenticateToken, async (req, res) => {
    try {
        const customerId = req.params.id;

        // Get customer details with account summary
        const [customers] = await pool.execute(`
            SELECT 
                c.*,
                u.full_name as created_by_name
            FROM customers c
            LEFT JOIN users u ON c.created_by = u.id
            WHERE c.id = ? OR c.customer_id = ?
        `, [customerId, customerId]);

        if (customers.length === 0) {
            return res.status(404).json({ 
                error: 'Customer not found',
                message: 'The requested customer does not exist.'
            });
        }

        const customer = customers[0];

        // Get customer's accounts
        const [accounts] = await pool.execute(`
            SELECT 
                id,
                account_number,
                account_type,
                account_name,
                balance,
                interest_rate,
                account_status,
                opening_date,
                is_active
            FROM accounts 
            WHERE customer_id = ?
            ORDER BY created_at DESC
        `, [customer.id]);

        // Get recent transactions
        const [recentTransactions] = await pool.execute(`
            SELECT 
                t.transaction_id,
                t.transaction_type,
                t.amount,
                t.description,
                t.created_at,
                t.status,
                a.account_number
            FROM transactions t
            JOIN accounts a ON t.account_id = a.id
            WHERE a.customer_id = ?
            ORDER BY t.created_at DESC
            LIMIT 10
        `, [customer.id]);

        res.json({
            customer: {
                ...customer,
                accounts,
                recentTransactions,
                totalBalance: accounts.reduce((sum, acc) => acc.account_type !== 'loan' ? sum + parseFloat(acc.balance) : sum, 0),
                totalAccounts: accounts.length,
                activeAccounts: accounts.filter(acc => acc.is_active).length
            }
        });

    } catch (error) {
        console.error('Get customer error:', error);
        res.status(500).json({ 
            error: 'Failed to fetch customer',
            message: 'An error occurred while retrieving customer details.'
        });
    }
});

// ==========================================
// CREATE NEW CUSTOMER
// ==========================================

router.post('/', [
    authenticateToken,
    requireRole(['admin', 'manager']),
    body('first_name').notEmpty().isLength({ min: 2, max: 50 }).withMessage('First name must be 2-50 characters'),
    body('last_name').notEmpty().isLength({ min: 2, max: 50 }).withMessage('Last name must be 2-50 characters'),
    body('email').isEmail().withMessage('Valid email is required'),
    body('phone').notEmpty().matches(/^\+?[\d\s\-\(\)]+$/).withMessage('Valid phone number is required'),
    body('address').notEmpty().isLength({ min: 10, max: 500 }).withMessage('Address must be 10-500 characters'),
    body('city').notEmpty().isLength({ max: 50 }).withMessage('City is required'),
    body('state').notEmpty().isLength({ max: 50 }).withMessage('State is required'),
    body('postal_code').notEmpty().isLength({ max: 20 }).withMessage('Postal code is required'),
    body('date_of_birth').isISO8601().withMessage('Valid date of birth is required'),
    body('identification_type').isIn(['passport', 'driver_license', 'national_id', 'ssn']).withMessage('Invalid identification type'),
    body('identification_number').notEmpty().isLength({ min: 5, max: 50 }).withMessage('Valid identification number is required'),
    body('occupation').optional().isLength({ max: 100 }).withMessage('Occupation too long'),
    body('annual_income').optional().isFloat({ min: 0 }).withMessage('Annual income must be a positive number')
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
            first_name,
            last_name,
            email,
            phone,
            address,
            city,
            state,
            postal_code,
            country = 'United States',
            date_of_birth,
            identification_type,
            identification_number,
            occupation,
            annual_income
        } = req.body;

        // Check for duplicate email
        const [existingEmail] = await pool.execute(
            'SELECT id FROM customers WHERE email = ?',
            [email]
        );

        if (existingEmail.length > 0) {
            return res.status(400).json({ 
                error: 'Email already exists',
                message: 'A customer with this email address already exists.'
            });
        }

        // Check for duplicate identification number
        const [existingId] = await pool.execute(
            'SELECT id FROM customers WHERE identification_number = ?',
            [identification_number]
        );

        if (existingId.length > 0) {
            return res.status(400).json({ 
                error: 'Identification number already exists',
                message: 'A customer with this identification number already exists.'
            });
        }

        // Generate unique customer ID
        const customerIdPrefix = 'CUST';
        const [maxCustomer] = await pool.execute(
            'SELECT customer_id FROM customers WHERE customer_id LIKE ? ORDER BY customer_id DESC LIMIT 1',
            [`${customerIdPrefix}%`]
        );

        let nextNumber = 1;
        if (maxCustomer.length > 0) {
            const lastNumber = parseInt(maxCustomer[0].customer_id.replace(customerIdPrefix, ''));
            nextNumber = lastNumber + 1;
        }

        const customer_id = `${customerIdPrefix}${nextNumber.toString().padStart(6, '0')}`;

        // Validate age (must be 18+)
        const birthDate = new Date(date_of_birth);
        const today = new Date();
        const age = today.getFullYear() - birthDate.getFullYear();
        const monthDiff = today.getMonth() - birthDate.getMonth();
        
        if (age < 18 || (age === 18 && monthDiff < 0) || (age === 18 && monthDiff === 0 && today.getDate() < birthDate.getDate())) {
            return res.status(400).json({ 
                error: 'Age requirement not met',
                message: 'Customer must be at least 18 years old.'
            });
        }

        // Insert new customer
        const [result] = await pool.execute(`
            INSERT INTO customers (
                customer_id, first_name, last_name, email, phone, address, 
                city, state, postal_code, country, date_of_birth, 
                identification_type, identification_number, occupation, 
                annual_income, created_by
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `, [
            customer_id, first_name, last_name, email, phone, address,
            city, state, postal_code, country, date_of_birth,
            identification_type, identification_number, occupation,
            annual_income, req.user.id
        ]);

        // Log the action
        console.log(`✅ Customer created: ${customer_id} by ${req.user.username}`);

        res.status(201).json({
            message: 'Customer created successfully',
            customer: {
                id: result.insertId,
                customer_id,
                first_name,
                last_name,
                email
            }
        });

    } catch (error) {
        console.error('Create customer error:', error);
        res.status(500).json({ 
            error: 'Failed to create customer',
            message: 'An error occurred while creating the customer.'
        });
    }
});

// ==========================================
// UPDATE CUSTOMER
// ==========================================

router.put('/:id', [
    authenticateToken,
    requireRole(['admin', 'manager']),
    body('first_name').optional().isLength({ min: 2, max: 50 }).withMessage('First name must be 2-50 characters'),
    body('last_name').optional().isLength({ min: 2, max: 50 }).withMessage('Last name must be 2-50 characters'),
    body('email').optional().isEmail().withMessage('Valid email is required'),
    body('phone').optional().matches(/^\+?[\d\s\-\(\)]+$/).withMessage('Valid phone number is required'),
    body('address').optional().isLength({ min: 10, max: 500 }).withMessage('Address must be 10-500 characters'),
    body('occupation').optional().isLength({ max: 100 }).withMessage('Occupation too long'),
    body('annual_income').optional().isFloat({ min: 0 }).withMessage('Annual income must be a positive number'),
    body('kyc_status').optional().isIn(['pending', 'verified', 'rejected']).withMessage('Invalid KYC status'),
    body('risk_level').optional().isIn(['low', 'medium', 'high']).withMessage('Invalid risk level')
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

        const customerId = req.params.id;
        const updates = req.body;

        // Check if customer exists
        const [existing] = await pool.execute(
            'SELECT id, customer_id FROM customers WHERE id = ? OR customer_id = ?',
            [customerId, customerId]
        );

        if (existing.length === 0) {
            return res.status(404).json({ 
                error: 'Customer not found',
                message: 'The requested customer does not exist.'
            });
        }

        const customer = existing[0];

        // Check for duplicate email (if email is being updated)
        if (updates.email) {
            const [existingEmail] = await pool.execute(
                'SELECT id FROM customers WHERE email = ? AND id != ?',
                [updates.email, customer.id]
            );

            if (existingEmail.length > 0) {
                return res.status(400).json({ 
                    error: 'Email already exists',
                    message: 'Another customer with this email address already exists.'
                });
            }
        }

        // Build dynamic update query
        const allowedFields = [
            'first_name', 'last_name', 'email', 'phone', 'address', 'city', 
            'state', 'postal_code', 'occupation', 'annual_income', 'kyc_status', 
            'risk_level', 'notes'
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

        // Add updated_at and updated_by
        updateFields.push('updated_at = CURRENT_TIMESTAMP');

        // Execute update
        await pool.execute(`
            UPDATE customers 
            SET ${updateFields.join(', ')}
            WHERE id = ?
        `, [...updateValues, customer.id]);

        console.log(`📝 Customer updated: ${customer.customer_id} by ${req.user.username}`);

        res.json({
            message: 'Customer updated successfully',
            customer_id: customer.customer_id
        });

    } catch (error) {
        console.error('Update customer error:', error);
        res.status(500).json({ 
            error: 'Failed to update customer',
            message: 'An error occurred while updating the customer.'
        });
    }
});

// ==========================================
// DEACTIVATE CUSTOMER
// ==========================================

router.patch('/:id/deactivate', [
    authenticateToken,
    requireRole(['admin', 'manager']),
    body('reason').optional().isLength({ max: 255 }).withMessage('Reason too long')
], async (req, res) => {
    try {
        const customerId = req.params.id;
        const { reason } = req.body;

        // Check if customer exists
        const [existing] = await pool.execute(
            'SELECT id, customer_id, is_active FROM customers WHERE id = ? OR customer_id = ?',
            [customerId, customerId]
        );

        if (existing.length === 0) {
            return res.status(404).json({ 
                error: 'Customer not found',
                message: 'The requested customer does not exist.'
            });
        }

        const customer = existing[0];

        if (!customer.is_active) {
            return res.status(400).json({ 
                error: 'Customer already inactive',
                message: 'This customer is already deactivated.'
            });
        }

        // Deactivate customer and their accounts
        await pool.execute('START TRANSACTION');

        try {
            // Deactivate customer
            await pool.execute(`
                UPDATE customers 
                SET is_active = FALSE, notes = CONCAT(COALESCE(notes, ''), '\nDeactivated on ', NOW(), ' by ', ?, COALESCE(CONCAT(' - Reason: ', ?), ''))
                WHERE id = ?
            `, [req.user.username, reason, customer.id]);

            // Deactivate all customer accounts
            await pool.execute(`
                UPDATE accounts 
                SET is_active = FALSE, account_status = 'closed'
                WHERE customer_id = ? AND is_active = TRUE
            `, [customer.id]);

            await pool.execute('COMMIT');

            console.log(`🚫 Customer deactivated: ${customer.customer_id} by ${req.user.username}`);

            res.json({
                message: 'Customer deactivated successfully',
                customer_id: customer.customer_id
            });

        } catch (error) {
            await pool.execute('ROLLBACK');
            throw error;
        }

    } catch (error) {
        console.error('Deactivate customer error:', error);
        res.status(500).json({ 
            error: 'Failed to deactivate customer',
            message: 'An error occurred while deactivating the customer.'
        });
    }
});

// ==========================================
// CUSTOMER SEARCH
// ==========================================

router.get('/search/advanced', [
    authenticateToken,
    query('query').notEmpty().isLength({ min: 2, max: 100 }).withMessage('Search query must be 2-100 characters'),
    query('type').optional().isIn(['name', 'email', 'phone', 'id', 'all']).withMessage('Invalid search type')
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

        const searchQuery = req.query.query;
        const searchType = req.query.type || 'all';

        let whereClause = '';
        let queryParams = [];

        switch (searchType) {
            case 'name':
                whereClause = '(first_name LIKE ? OR last_name LIKE ? OR CONCAT(first_name, " ", last_name) LIKE ?)';
                queryParams = [`%${searchQuery}%`, `%${searchQuery}%`, `%${searchQuery}%`];
                break;
            case 'email':
                whereClause = 'email LIKE ?';
                queryParams = [`%${searchQuery}%`];
                break;
            case 'phone':
                whereClause = 'phone LIKE ?';
                queryParams = [`%${searchQuery}%`];
                break;
            case 'id':
                whereClause = '(customer_id LIKE ? OR identification_number LIKE ?)';
                queryParams = [`%${searchQuery}%`, `%${searchQuery}%`];
                break;
            default: // 'all'
                whereClause = `(
                    first_name LIKE ? OR 
                    last_name LIKE ? OR 
                    email LIKE ? OR 
                    customer_id LIKE ? OR
                    phone LIKE ? OR
                    identification_number LIKE ?
                )`;
                const searchTerm = `%${searchQuery}%`;
                queryParams = [searchTerm, searchTerm, searchTerm, searchTerm, searchTerm, searchTerm];
        }

        const [customers] = await pool.execute(`
            SELECT 
                customer_id,
                first_name,
                last_name,
                email,
                phone,
                kyc_status,
                is_active,
                created_at
            FROM customers 
            WHERE ${whereClause}
            ORDER BY 
                CASE WHEN is_active = TRUE THEN 0 ELSE 1 END,
                created_at DESC
            LIMIT 20
        `, queryParams);

        res.json({
            customers,
            searchQuery,
            searchType,
            count: customers.length
        });

    } catch (error) {
        console.error('Customer search error:', error);
        res.status(500).json({ 
            error: 'Failed to search customers',
            message: 'An error occurred while searching for customers.'
        });
    }
});

// ==========================================
// CUSTOMER STATISTICS
// ==========================================

router.get('/stats/overview', authenticateToken, async (req, res) => {
    try {
        // Get various customer statistics
        const [stats] = await pool.execute(`
            SELECT 
                COUNT(*) as total_customers,
                COUNT(CASE WHEN is_active = TRUE THEN 1 END) as active_customers,
                COUNT(CASE WHEN kyc_status = 'verified' THEN 1 END) as verified_customers,
                COUNT(CASE WHEN kyc_status = 'pending' THEN 1 END) as pending_kyc,
                COUNT(CASE WHEN DATE(created_at) = CURDATE() THEN 1 END) as new_today,
                COUNT(CASE WHEN MONTH(created_at) = MONTH(CURDATE()) AND YEAR(created_at) = YEAR(CURDATE()) THEN 1 END) as new_this_month
            FROM customers
        `);

        // Get customers by risk level
        const [riskLevels] = await pool.execute(`
            SELECT 
                risk_level,
                COUNT(*) as count
            FROM customers 
            WHERE is_active = TRUE
            GROUP BY risk_level
        `);

        // Get top customers by balance
        const [topCustomers] = await pool.execute(`
            SELECT 
                c.customer_id,
                CONCAT(c.first_name, ' ', c.last_name) as full_name,
                SUM(CASE WHEN a.account_type != 'loan' THEN a.balance ELSE 0 END) as total_balance
            FROM customers c
            JOIN accounts a ON c.id = a.customer_id
            WHERE c.is_active = TRUE AND a.is_active = TRUE
            GROUP BY c.id
            ORDER BY total_balance DESC
            LIMIT 10
        `);

        res.json({
            overview: stats[0],
            riskDistribution: riskLevels,
            topCustomers,
            generatedAt: new Date().toISOString()
        });

    } catch (error) {
        console.error('Customer stats error:', error);
        res.status(500).json({ 
            error: 'Failed to fetch customer statistics',
            message: 'An error occurred while retrieving customer statistics.'
        });
    }
});

module.exports = router;