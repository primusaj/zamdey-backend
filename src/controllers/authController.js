const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

// 🚨 INJECTED FOR ADMIN ALERTS
const notificationService = require('../services/notificationService'); 

const wait = (ms) => new Promise(r => setTimeout(r, ms));
const withRetry = async (fn, retries = 3) => {
  for (let i = 0; i < retries; i++) {
    try { return await fn(); } 
    catch (error) {
      if (i === retries - 1) throw error; 
      console.log(`⚠️ Database busy. Retrying... (${i + 1}/${retries})`);
      await wait(3000); 
    }
  }
};

const generateToken = (id, role, email) => {
  return jwt.sign({ id, role, email }, process.env.JWT_SECRET, { expiresIn: '30d' });
};

// ==========================================
// 1. REGISTRATION (Handles Multi-Part Form Data)
// ==========================================
const register = async (req, res) => {
  try {
    const { 
        full_name, email, password, role, phone, address, zone_name, 
        vehicle_type, restaurant_name,
        momo_provider, momo_number, momo_account_name,
        push_token 
    } = req.body;
    
    if (!full_name || !email || !password) return res.status(400).json({ message: 'Please add all required fields' });

    // 📂 EXTRACT UPLOADED FILES FROM MULTER
    let id_card_front_url = null;
    let id_card_back_url = null;
    let license_url = null;

    if (req.files) {
        if (req.files.idCardFront && req.files.idCardFront[0]) {
            id_card_front_url = req.files.idCardFront[0].path.replace(/\\/g, '/');
        }
        if (req.files.idCardBack && req.files.idCardBack[0]) {
            id_card_back_url = req.files.idCardBack[0].path.replace(/\\/g, '/');
        }
        if (req.files.drivingLicense && req.files.drivingLicense[0]) {
            license_url = req.files.drivingLicense[0].path.replace(/\\/g, '/');
        }
    }

    const userExists = await withRetry(() => prisma.user.findUnique({ where: { email } }));
    if (userExists) return res.status(400).json({ message: 'User already exists' });

    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password, salt);

    // 🏗️ CREATE USER AND NESTED PROFILES
    const user = await withRetry(() => prisma.user.create({
      data: {
        full_name, 
        email, 
        phone, 
        password_hash: hashedPassword, 
        role: role || 'CUSTOMER',
        push_token: push_token || null, 
        
        restaurant_profile: role === 'RESTAURANT' ? { 
            create: { 
                restaurant_name: restaurant_name || full_name + " Kitchen", 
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
        
        rider_profile: role === 'RIDER' ? { 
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
        
        customer_profile: role === 'CUSTOMER' ? { create: {} } : undefined
      },
      include: { restaurant_profile: true, rider_profile: true, customer_profile: true }
    }));

    if (user.role === 'RESTAURANT' || user.role === 'RIDER') {
        // 🚨 WAKE UP THE ADMIN (NEW REGISTRATION ALERT)
        try {
            const admins = await prisma.user.findMany({ where: { role: 'ADMIN' } });
            for (const admin of admins) {
                await notificationService.sendNotification({
                    userId: admin.id,
                    title: "🛡️ New Partner Application",
                    body: `${full_name} has applied to join as a ${user.role}.`,
                    type: "SYSTEM_ALERT",
                    io: req.app?.get('socketio') 
                });
            }
        } catch (adminAlertError) {
            console.error("Failed to alert admin on signup:", adminAlertError);
        }

        return res.status(201).json({ id: user.id, _id: user.id, name: user.full_name, email: user.email, role: user.role, status: 'PENDING', message: "Application Submitted. Waiting for Admin Approval." });
    }

    res.status(201).json({ id: user.id, _id: user.id, name: user.full_name, email: user.email, role: user.role, status: 'ACTIVE', token: generateToken(user.id, user.role, user.email) });
  } catch (error) { 
      res.status(500).json({ message: error.message }); 
  }
};

// ==========================================
// 2. LOGIN
// ==========================================
const login = async (req, res) => {
  try {
    const { email, password, push_token } = req.body; 
    
    let user = await withRetry(() => prisma.user.findUnique({ 
        where: { email }, 
        include: { restaurant_profile: true, rider_profile: true, admin_profile: true, customer_profile: true } 
    }));

    if (user && (await bcrypt.compare(password, user.password_hash))) {
      let profileId = null; let accountStatus = 'ACTIVE'; let commissionRate = 0;

      if (user.role === 'RIDER') { profileId = user.rider_profile?.id; accountStatus = user.rider_profile?.account_status; commissionRate = user.rider_profile?.delivery_commission_rate; } 
      else if (user.role === 'RESTAURANT') { profileId = user.restaurant_profile?.id; accountStatus = user.restaurant_profile?.account_status; commissionRate = user.restaurant_profile?.food_commission_rate; }
      else if (user.role === 'CUSTOMER') { profileId = user.customer_profile?.id; }
      else if (user.role === 'ADMIN') { profileId = user.admin_profile?.id; }

      if (accountStatus === 'SUSPENDED') return res.status(403).json({ message: "Your account has been suspended. Contact Support." });
      if (accountStatus === 'PENDING') return res.status(403).json({ message: "Application under review. Please wait for Admin approval.", status: 'PENDING' });

      if (push_token && user.push_token !== push_token) {
          await prisma.user.update({
              where: { id: user.id },
              data: { push_token }
          });
      }

      res.json({ id: user.id, _id: user.id, profile_id: profileId, name: user.full_name, email: user.email, phone: user.phone, role: user.role, status: accountStatus, commission_rate: commissionRate, token: generateToken(user.id, user.role, user.email) });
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
        const user = await prisma.user.findUnique({ where: { id: userId }, include: { customer_profile: true } });
        if (!user) return res.status(404).json({ success: false, message: 'User not found' });
        
        const addresses = user.customer_profile?.saved_addresses || "[]";
        res.json({ success: true, user: { id: user.id, name: user.full_name, email: user.email, phone: user.phone, addresses: addresses } });
    } catch (error) { res.status(500).json({ success: false, message: 'Server error retrieving profile' }); }
};

const updateProfile = async (req, res) => {
    try {
        const userId = req.user.id || req.user.userId;
        const { name, email, phone, addresses } = req.body;

        const updatedUser = await prisma.user.update({ where: { id: userId }, data: { full_name: name, email: email, phone: phone } });

        if (addresses) {
            try {
                const customer = await prisma.customerProfile.findUnique({ where: { user_id: userId } });
                if (customer) { await prisma.customerProfile.update({ where: { id: customer.id }, data: { saved_addresses: addresses } }); }
            } catch (e) { console.log("Silent address fail"); }
        }
        res.json({ success: true, message: "Profile updated successfully", user: updatedUser });
    } catch (error) { res.status(500).json({ success: false, message: 'Server error updating profile' }); }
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
    try {
        const settings = await prisma.platformSettings.findFirst();
        
        const supportContacts = settings ? {
            phone: settings.support_phone,
            whatsapp: settings.support_whatsapp
        } : { phone: "+237670000000", whatsapp: "237670000000" };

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