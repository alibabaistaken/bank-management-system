// ==========================================
// AUTHENTICATION ROUTES
// ==========================================

const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { body, validationResult } = require('express-validator');
const { pool } = require('../config/database');
const { authenticateToken, rateLimit } = require('../middleware/auth');

const router = express.Router();

// Rate limiting for auth routes
const authRateLimit = rateLimit(5, 15 * 60 * 1000); // 5 requests per 15 minutes

// ==========================================
// LOGIN ROUTE
// ==========================================

router.post('/login', [
    authRateLimit,
    body('username')
        .notEmpty()
        .withMessage('Username is required')
        .isLength({ min: 3, max: 50 })
        .withMessage('Username must be between 3 and 50 characters'),
    body('password')
        .notEmpty()
        .withMessage('Password is required')
        .isLength({ min: 6 })
        .withMessage('Password must be at least 6 characters')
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

        const { username, password } = req.body;

        // Find user in database
        const [rows] = await pool.execute(
            'SELECT id, username, password, email, full_name, role, is_active FROM users WHERE username = ?',
            [username]
        );

        if (rows.length === 0) {
            return res.status(401).json({ 
                error: 'Invalid credentials',
                message: 'Username or password is incorrect'
            });
        }

        const user = rows[0];

        // Check if user is active
        if (!user.is_active) {
            return res.status(401).json({ 
                error: 'Account disabled',
                message: 'Your account has been disabled. Please contact administrator.'
            });
        }

        // Verify password
        const isValidPassword = await bcrypt.compare(password, user.password);
        if (!isValidPassword) {
            return res.status(401).json({ 
                error: 'Invalid credentials',
                message: 'Username or password is incorrect'
            });
        }

        // Generate JWT token
        const token = jwt.sign(
            { 
                id: user.id, 
                username: user.username, 
                role: user.role 
            },
            process.env.JWT_SECRET,
            { expiresIn: process.env.JWT_EXPIRES_IN || '8h' }
        );

        // Update last login timestamp
        await pool.execute(
            'UPDATE users SET updated_at = CURRENT_TIMESTAMP WHERE id = ?',
            [user.id]
        );

        // Log successful login
        console.log(`✅ User ${username} logged in successfully from ${req.ip}`);

        // Return success response
        res.json({
            message: 'Login successful',
            token,
            user: {
                id: user.id,
                username: user.username,
                email: user.email,
                full_name: user.full_name,
                role: user.role
            }
        });

    } catch (error) {
        console.error('Login error:', error);
        res.status(500).json({ 
            error: 'Internal server error',
            message: 'An error occurred during login. Please try again.'
        });
    }
});

// ==========================================
// LOGOUT ROUTE
// ==========================================

router.post('/logout', authenticateToken, async (req, res) => {
    try {
        // In a production app, you would add the token to a blacklist
        // For now, we'll just return success
        
        console.log(`👋 User ${req.user.username} logged out`);
        
        res.json({
            message: 'Logout successful'
        });

    } catch (error) {
        console.error('Logout error:', error);
        res.status(500).json({ 
            error: 'Internal server error',
            message: 'An error occurred during logout.'
        });
    }
});

// ==========================================
// VERIFY TOKEN ROUTE
// ==========================================

router.get('/verify', authenticateToken, async (req, res) => {
    try {
        // Get fresh user data from database
        const [rows] = await pool.execute(
            'SELECT id, username, email, full_name, role, is_active FROM users WHERE id = ?',
            [req.user.id]
        );

        if (rows.length === 0 || !rows[0].is_active) {
            return res.status(401).json({ 
                error: 'Invalid user',
                message: 'User account not found or disabled'
            });
        }

        const user = rows[0];

        res.json({
            message: 'Token valid',
            user: {
                id: user.id,
                username: user.username,
                email: user.email,
                full_name: user.full_name,
                role: user.role
            }
        });

    } catch (error) {
        console.error('Token verification error:', error);
        res.status(500).json({ 
            error: 'Internal server error',
            message: 'An error occurred during token verification.'
        });
    }
});

// ==========================================
// CHANGE PASSWORD ROUTE
// ==========================================

router.post('/change-password', [
    authenticateToken,
    body('currentPassword')
        .notEmpty()
        .withMessage('Current password is required'),
    body('newPassword')
        .isLength({ min: 6 })
        .withMessage('New password must be at least 6 characters')
        .matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)/)
        .withMessage('New password must contain at least one lowercase letter, one uppercase letter, and one number'),
    body('confirmPassword')
        .custom((value, { req }) => {
            if (value !== req.body.newPassword) {
                throw new Error('Password confirmation does not match');
            }
            return true;
        })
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

        const { currentPassword, newPassword } = req.body;
        const userId = req.user.id;

        // Get current user password
        const [rows] = await pool.execute(
            'SELECT password FROM users WHERE id = ?',
            [userId]
        );

        if (rows.length === 0) {
            return res.status(404).json({ 
                error: 'User not found'
            });
        }

        // Verify current password
        const isValidPassword = await bcrypt.compare(currentPassword, rows[0].password);
        if (!isValidPassword) {
            return res.status(401).json({ 
                error: 'Invalid current password'
            });
        }

        // Hash new password
        const hashedNewPassword = await bcrypt.hash(newPassword, 10);

        // Update password in database
        await pool.execute(
            'UPDATE users SET password = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
            [hashedNewPassword, userId]
        );

        console.log(`🔐 User ${req.user.username} changed password`);

        res.json({
            message: 'Password changed successfully'
        });

    } catch (error) {
        console.error('Change password error:', error);
        res.status(500).json({ 
            error: 'Internal server error',
            message: 'An error occurred while changing password.'
        });
    }
});

// ==========================================
// REFRESH TOKEN ROUTE
// ==========================================

router.post('/refresh', authenticateToken, async (req, res) => {
    try {
        // Generate new token
        const token = jwt.sign(
            { 
                id: req.user.id, 
                username: req.user.username, 
                role: req.user.role 
            },
            process.env.JWT_SECRET,
            { expiresIn: process.env.JWT_EXPIRES_IN || '8h' }
        );

        res.json({
            message: 'Token refreshed successfully',
            token
        });

    } catch (error) {
        console.error('Refresh token error:', error);
        res.status(500).json({ 
            error: 'Internal server error',
            message: 'An error occurred while refreshing token.'
        });
    }
});

// ==========================================
// USER PROFILE ROUTE
// ==========================================

router.get('/profile', authenticateToken, async (req, res) => {
    try {
        // Get user profile data
        const [rows] = await pool.execute(
            'SELECT id, username, email, full_name, role, created_at, updated_at FROM users WHERE id = ?',
            [req.user.id]
        );

        if (rows.length === 0) {
            return res.status(404).json({ 
                error: 'User not found'
            });
        }

        const user = rows[0];

        res.json({
            message: 'Profile retrieved successfully',
            user: {
                id: user.id,
                username: user.username,
                email: user.email,
                full_name: user.full_name,
                role: user.role,
                created_at: user.created_at,
                updated_at: user.updated_at
            }
        });

    } catch (error) {
        console.error('Get profile error:', error);
        res.status(500).json({ 
            error: 'Internal server error',
            message: 'An error occurred while retrieving profile.'
        });
    }
});

// ==========================================
// UPDATE PROFILE ROUTE
// ==========================================

router.put('/profile', [
    authenticateToken,
    body('email')
        .isEmail()
        .withMessage('Valid email is required'),
    body('full_name')
        .notEmpty()
        .withMessage('Full name is required')
        .isLength({ min: 2, max: 100 })
        .withMessage('Full name must be between 2 and 100 characters')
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

        const { email, full_name } = req.body;
        const userId = req.user.id;

        // Check if email is already taken by another user
        const [existingUser] = await pool.execute(
            'SELECT id FROM users WHERE email = ? AND id != ?',
            [email, userId]
        );

        if (existingUser.length > 0) {
            return res.status(400).json({ 
                error: 'Email already taken',
                message: 'This email address is already registered to another user.'
            });
        }

        // Update profile
        await pool.execute(
            'UPDATE users SET email = ?, full_name = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
            [email, full_name, userId]
        );

        console.log(`👤 User ${req.user.username} updated profile`);

        res.json({
            message: 'Profile updated successfully'
        });

    } catch (error) {
        console.error('Update profile error:', error);
        res.status(500).json({ 
            error: 'Internal server error',
            message: 'An error occurred while updating profile.'
        });
    }
});

module.exports = router;