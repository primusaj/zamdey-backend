const prisma = require('../utils/prisma');
const { ensureSchema } = require('../utils/ensureSchema');
const { saveUploadedFile } = require('../utils/mediaStorage');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { getJwtSecret } = require('../utils/jwtSecret');

// 🚨 INJECTED FOR ADMIN ALERTS
const notificationService = require('../services/notificationService'); 

const isMissingSchemaError = (error) =>
  error?.code === 'P2022' ||
  error?.code === 'P2021' ||
  /does not exist in the current database/i.test(error?.message || '');

const wait = (ms) => new Promise(r => setTimeout(r, ms));
const withRetry = async (fn, retries = 3) => {
  let schemaSynced = false;
  for (let i = 0; i < retries; i++) {
    try { return await fn(); }
    catch (error) {
      if (isMissingSchemaError(error) && !schemaSynced) {
        schemaSynced = true;
        console.log('🛠️ Missing database column/table detected. Syncing schema...');
        const synced = await ensureSchema({ force: true });
        if (synced) continue;
      }
      if (i === retries - 1 || String(error?.code || '').startsWith('P2')) throw error;
      console.log(`⚠️ Database busy. Retrying... (${i + 1}/${retries})`);
      await wait(3000);
    }
  }
};

const generateToken = (id, role, email) => {
  return jwt.sign({ id, role, email }, getJwtSecret(), { expiresIn: '30d' });
};

const parseSavedAddresses = (raw) => {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
};

const normalizeEmail = (value) => (typeof value === 'string' ? value.trim().toLowerCase() : '');

// ==========================================
// 1. REGISTRATION (Handles Multi-Part Form Data)
// ==========================================
const register = async (req, res) => {
  try {
    const {
        full_name, name, email: rawEmail, password, role, phone, address, zone_name,
        vehicle_type, restaurant_name,
        momo_provider, momo_number, momo_account_name,
        push_token
    } = req.body;

    const resolvedFullName = (full_name ?? name ?? '').trim();
    const email = normalizeEmail(rawEmail);
    const requestedRole = typeof role === 'string' ? role.trim().toUpperCase() : '';
    const resolvedRole = ['CUSTOMER', 'RESTAURANT', 'RIDER'].includes(requestedRole)
      ? requestedRole
      : 'CUSTOMER';

    if (!resolvedFullName || !email || !password) {
      return res.status(400).json({ message: 'Please add all required fields' });
    }

    // 📂 EXTRACT UPLOADED FILES FROM MULTER
    let id_card_front_url = null;
    let id_card_back_url = null;
    let license_url = null;

    if (req.files) {
        if (req.files.idCardFront && req.files.idCardFront[0]) {
            id_card_front_url = await saveUploadedFile(req.files.idCardFront[0], req);
        }
        if (req.files.idCardBack && req.files.idCardBack[0]) {
            id_card_back_url = await saveUploadedFile(req.files.idCardBack[0], req);
        }
        if (req.files.drivingLicense && req.files.drivingLicense[0]) {
            license_url = await saveUploadedFile(req.files.drivingLicense[0], req);
        }
    }

    const userExists = await withRetry(() =>
      prisma.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' } } })
    );
    if (userExists) return res.status(400).json({ message: 'User already exists' });

    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password, salt);

    // 🏗️ CREATE USER AND NESTED PROFILES
    const user = await withRetry(() => prisma.user.create({
      data: {
        full_name: resolvedFullName,
        email,
        phone,
        password_hash: hashedPassword,
        role: resolvedRole,
        push_token: push_token || null,

        restaurant_profile: resolvedRole === 'RESTAURANT' ? {
            create: {
                restaurant_name: restaurant_name || resolvedFullName + " Kitchen",
                phone,
                address: address || "No Address Provided",
                account_status: 'PENDING',
                wallet_balance: 0.0,
                momo_provider: momo_provider || null,
                momo_number: momo_number || null,
                momo_account_name: momo_account_name || null,
                id_card_front_url: id_card_front_url || null,
                id_card_back_url: id_card_back_url || null
            }
        } : undefined,

        rider_profile: resolvedRole === 'RIDER' ? {
            create: {
                phone,
                current_zone: zone_name || "Unassigned",
                account_status: 'PENDING',
                wallet_balance: 0.0,
                status: 'OFFLINE',
                vehicle_type: vehicle_type || "BIKE",
                momo_provider: momo_provider || null,
                momo_number: momo_number || null,
                momo_account_name: momo_account_name || null,
                id_card_front_url: id_card_front_url || null,
                id_card_back_url: id_card_back_url || null,
                license_url: license_url || null
            }
        } : undefined,

        customer_profile: resolvedRole === 'CUSTOMER' ? { create: {} } : undefined
      },
      include: {
        restaurant_profile: resolvedRole === 'RESTAURANT',
        rider_profile: resolvedRole === 'RIDER',
        customer_profile: resolvedRole === 'CUSTOMER'
      }
    }));

    if (user.role === 'RESTAURANT' || user.role === 'RIDER') {
        // 🚨 WAKE UP THE ADMIN (NEW REGISTRATION ALERT)
        try {
            const admins = await prisma.user.findMany({ where: { role: 'ADMIN' } });
            for (const admin of admins) {
                await notificationService.sendNotification({
                    userId: admin.id,
                    title: "🛡️ New Partner Application",
                    body: `${resolvedFullName} has applied to join as a ${user.role}.`,
                    type: "SYSTEM_ALERT",
                    io: req.app?.get('socketio')
                });
            }
        } catch (adminAlertError) {
            console.error("Failed to alert admin on signup:", adminAlertError);
        }

        return res.status(201).json({
            id: user.id,
            _id: user.id,
            name: user.full_name,
            full_name: user.full_name,
            email: user.email,
            phone: user.phone,
            role: user.role,
            status: 'PENDING',
            message: "Application Submitted. Waiting for Admin Approval."
        });
    }

    // Optional lightweight alert on customer signup
    try {
        const admins = await prisma.user.findMany({ where: { role: 'ADMIN' } });
        for (const admin of admins) {
            await notificationService.sendNotification({
                userId: admin.id,
                title: "👤 New Customer Signup",
                body: `${resolvedFullName} registered a customer account.`,
                type: "SYSTEM_ALERT",
                io: req.app?.get('socketio')
            });
        }
    } catch (adminAlertError) {
        console.error("Failed to alert admin on customer signup:", adminAlertError);
    }

    const addresses = parseSavedAddresses(user.customer_profile?.saved_addresses);

    res.status(201).json({
        id: user.id,
        _id: user.id,
        profile_id: user.customer_profile?.id || null,
        name: user.full_name,
        full_name: user.full_name,
        email: user.email,
        phone: user.phone,
        addresses,
        role: user.role,
        status: 'ACTIVE',
        token: generateToken(user.id, user.role, user.email)
    });
  } catch (error) {
      res.status(500).json({ message: error.message });
  }
};

// ==========================================
// 2. LOGIN
// ==========================================
const login = async (req, res) => {
  try {
    const { email: rawEmail, password, push_token } = req.body;
    const trimmedEmail = typeof rawEmail === 'string' ? rawEmail.trim() : '';
    const email = normalizeEmail(trimmedEmail);

    if (!email || !password) {
      return res.status(400).json({ message: 'Email and password are required' });
    }

    let user = await withRetry(() => prisma.user.findUnique({
        where: { email },
        include: { restaurant_profile: true, rider_profile: true, admin_profile: true }
    }));

    if (!user) {
      user = await withRetry(() => prisma.user.findFirst({
          where: { email: { equals: trimmedEmail, mode: 'insensitive' } },
          include: { restaurant_profile: true, rider_profile: true, admin_profile: true }
      }));
    }

    if (user && (await bcrypt.compare(password, user.password_hash))) {
      let profileId = null; let accountStatus = 'ACTIVE'; let commissionRate = 0; let addresses = [];

      if (user.role === 'RIDER') { profileId = user.rider_profile?.id; accountStatus = user.rider_profile?.account_status; commissionRate = user.rider_profile?.delivery_commission_rate; }
      else if (user.role === 'RESTAURANT') { profileId = user.restaurant_profile?.id; accountStatus = user.restaurant_profile?.account_status; commissionRate = user.restaurant_profile?.food_commission_rate; }
      else if (user.role === 'CUSTOMER') {
          const customerProfile = await withRetry(() =>
              prisma.customerProfile.findUnique({ where: { user_id: user.id } })
          );
          profileId = customerProfile?.id || null;
          addresses = parseSavedAddresses(customerProfile?.saved_addresses);
      }
      else if (user.role === 'ADMIN') { profileId = user.admin_profile?.id; }

      if (accountStatus === 'SUSPENDED') return res.status(403).json({ message: "Your account has been suspended. Contact Support." });
      if (accountStatus === 'PENDING') return res.status(403).json({ message: "Application under review. Please wait for Admin approval.", status: 'PENDING' });

      if (push_token && user.push_token !== push_token) {
          await prisma.user.update({
              where: { id: user.id },
              data: { push_token }
          });
      }

      res.json({
          id: user.id,
          _id: user.id,
          profile_id: profileId,
          name: user.full_name,
          full_name: user.full_name,
          email: user.email,
          phone: user.phone,
          addresses,
          role: user.role,
          status: accountStatus,
          commission_rate: commissionRate,
          token: generateToken(user.id, user.role, user.email)
      });
    } else {
      res.status(401).json({ message: 'Invalid email or password' });
    }
  } catch (error) { res.status(500).json({ message: error.message }); }
};

// ==========================================
// 3. PROFILE MANAGEMENT
// ==========================================
const getProfile = async (req, res) => {
    try {
        const userId = req.user.id || req.user.userId;
        const user = await withRetry(() =>
            prisma.user.findUnique({ where: { id: userId } })
        );
        if (!user) return res.status(404).json({ success: false, message: 'User not found' });

        let addresses = [];
        if (user.role === 'CUSTOMER') {
            const customerProfile = await withRetry(() =>
                prisma.customerProfile.findUnique({ where: { user_id: userId } })
            );
            addresses = parseSavedAddresses(customerProfile?.saved_addresses);
        }

        res.json({
            success: true,
            user: {
                id: user.id,
                _id: user.id,
                name: user.full_name,
                full_name: user.full_name,
                email: user.email,
                phone: user.phone,
                role: user.role,
                addresses
            }
        });
    } catch (error) { res.status(500).json({ success: false, message: 'Server error retrieving profile' }); }
};

const updateProfile = async (req, res) => {
    try {
        const userId = req.user.id || req.user.userId;
        const { name, full_name, email, phone, addresses } = req.body;

        const resolvedName = name ?? full_name;
        const normalizedEmail = typeof email === 'string' && email.trim() ? normalizeEmail(email) : undefined;

        if (normalizedEmail) {
            const conflictingUser = await withRetry(() => prisma.user.findFirst({
                where: {
                    email: { equals: normalizedEmail, mode: 'insensitive' },
                    NOT: { id: userId }
                }
            }));
            if (conflictingUser) {
                return res.status(400).json({ success: false, message: 'Email is already in use by another account' });
            }
        }

        const userData = {};
        if (resolvedName !== undefined && String(resolvedName).trim()) userData.full_name = String(resolvedName).trim();
        if (normalizedEmail !== undefined) userData.email = normalizedEmail;
        if (phone !== undefined) userData.phone = phone;

        const updatedUser = await withRetry(() =>
            Object.keys(userData).length > 0
                ? prisma.user.update({ where: { id: userId }, data: userData, include: { customer_profile: true } })
                : prisma.user.findUnique({ where: { id: userId }, include: { customer_profile: true } })
        );

        if (!updatedUser) {
            return res.status(404).json({ success: false, message: 'User not found' });
        }

        let savedAddressesRaw = updatedUser.customer_profile?.saved_addresses || null;

        if (addresses !== undefined) {
            const serializedAddresses = typeof addresses === 'string'
                ? addresses
                : JSON.stringify(Array.isArray(addresses) ? addresses : []);

            const existingCustomer = updatedUser.customer_profile
                || await withRetry(() => prisma.customerProfile.findUnique({ where: { user_id: userId } }));

            if (existingCustomer) {
                const updatedProfile = await withRetry(() => prisma.customerProfile.update({
                    where: { id: existingCustomer.id },
                    data: { saved_addresses: serializedAddresses }
                }));
                savedAddressesRaw = updatedProfile.saved_addresses;
            } else if (updatedUser.role === 'CUSTOMER') {
                const createdProfile = await withRetry(() => prisma.customerProfile.create({
                    data: { user_id: userId, saved_addresses: serializedAddresses }
                }));
                savedAddressesRaw = createdProfile.saved_addresses;
            }
        }

        const parsedAddresses = parseSavedAddresses(savedAddressesRaw);

        res.json({
            success: true,
            message: "Profile updated successfully",
            user: {
                id: updatedUser.id,
                _id: updatedUser.id,
                name: updatedUser.full_name,
                full_name: updatedUser.full_name,
                email: updatedUser.email,
                phone: updatedUser.phone,
                role: updatedUser.role,
                addresses: parsedAddresses
            }
        });
    } catch (error) {
        console.error("Update Profile Error:", error);
        res.status(500).json({ success: false, message: 'Server error updating profile' });
    }
};

const deleteAccount = async (req, res) => {
    try {
        const userId = req.user.id || req.user.userId;
        await prisma.user.delete({ where: { id: userId } });
        res.json({ success: true, message: "Account and associated data deleted successfully." });
    } catch (error) {
        res.status(500).json({ success: false, message: 'Server error deleting account. Ensure relations cascade.' });
    }
};

// ==========================================
// 4. PLATFORM SUPPORT SETTINGS
// ==========================================
const getSupportInfo = async (req, res) => {
    const defaultContacts = { phone: "+237670000000", whatsapp: "237670000000" };
    if (!prisma.isDatabaseConfigured()) {
        return res.json({ success: true, contacts: defaultContacts });
    }

    try {
        const settings = await prisma.platformSettings.findFirst();

        const supportContacts = settings ? {
            phone: settings.support_phone,
            whatsapp: settings.support_whatsapp
        } : defaultContacts;

        res.json({ success: true, contacts: supportContacts });
    } catch (error) {
        res.status(500).json({ success: false, message: 'Failed to fetch support contacts' });
    }
};

const updateSupportInfo = async (req, res) => {
    try {
        if (req.user.role !== 'ADMIN') {
            return res.status(403).json({ success: false, message: "Admin access required." });
        }

        const { phone, whatsapp } = req.body;
        const existingSettings = await prisma.platformSettings.findFirst();

        let updatedSettings;
        if (existingSettings) {
            updatedSettings = await prisma.platformSettings.update({
                where: { id: existingSettings.id },
                data: { support_phone: phone, support_whatsapp: whatsapp }
            });
        } else {
            updatedSettings = await prisma.platformSettings.create({
                data: { support_phone: phone, support_whatsapp: whatsapp }
            });
        }

        req.app?.get('socketio')?.emit('platform_settings_updated', updatedSettings);
        res.json({ success: true, message: "Support contacts updated successfully.", contacts: updatedSettings });
    } catch (error) {
        console.error("Settings Update Error:", error);
        res.status(500).json({ success: false, message: 'Failed to update settings.' });
    }
};

module.exports = { register, login, getProfile, updateProfile, getSupportInfo, updateSupportInfo, deleteAccount };