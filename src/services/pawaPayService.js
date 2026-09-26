const axios = require('axios');
const { v4: uuidv4 } = require('uuid');

// 🔐 PAWAPAY CONFIG
// Use environment variables so you can switch from Sandbox to Production without changing code
const CONFIG = {
    token: process.env.PAWAPAY_TOKEN,
    // Sandbox: https://api.sandbox.pawapay.cloud/v1
    // Production: https://api.pawapay.cloud/v1
    baseUrl: process.env.PAWAPAY_BASE_URL || 'https://api.sandbox.pawapay.cloud/v1', 
};

// 🛠️ HELPER: Format Phone Number
// PawaPay strictly requires the MSISDN format with country code and NO plus sign (e.g., 237671234567)
const formatPhone = (phone) => {
    if (!phone) return "";
    let cleanPhone = phone.replace(/\D/g, ''); // Remove spaces, dashes, plus signs
    // If user entered 9 digits (e.g., 671234567), append Cameroon country code
    if (cleanPhone.length === 9) {
        cleanPhone = '237' + cleanPhone;
    }
    return cleanPhone;
};

// 🛠️ HELPER: Determine Carrier (MTN or Orange)
const getCorrespondent = (cleanPhone) => {
    // In Cameroon: 67, 65 (partially), 68 are MTN. 69 is Orange.
    // PawaPay Codes: MTN_MOMO_CMR, ORANGE_MOMO_CMR
    if (cleanPhone.startsWith('23769')) {
        return 'ORANGE_MOMO_CMR';
    }
    // Defaulting to MTN for 67, 68, and 65
    return 'MTN_MOMO_CMR';
};

// ==========================================
// 1. DEPOSITS (PAY-INS: Customers paying for food)
// ==========================================
exports.initiateCharge = async (amount, phoneNumber, orderId) => {
    const depositId = uuidv4(); 
    const cleanPhone = formatPhone(phoneNumber);
    const correspondent = getCorrespondent(cleanPhone);

    console.log(`🔌 PawaPay [DEPOSIT]: Charging ${amount} XAF via ${correspondent} for Order ${orderId}`);

    try {
        const response = await axios.post(
            `${CONFIG.baseUrl}/deposits`,
            {
                depositId: depositId,
                amount: amount.toString(),
                currency: "XAF",
                country: "CMR",
                correspondent: correspondent,
                payer: {
                    type: "MSISDN",
                    address: cleanPhone
                },
                statementDescription: `Zamdey Order ${orderId.substring(0, 8)}`
            },
            {
                headers: {
                    'Authorization': `Bearer ${CONFIG.token}`,
                    'Content-Type': 'application/json'
                }
            }
        );

        return { 
            success: true, 
            status: 'PENDING', 
            depositId: depositId, 
            originalData: response.data 
        };

    } catch (error) {
        console.error("❌ PawaPay Deposit Error:", error.response?.data || error.message);

        // 🛡️ DEV FALLBACK: Prevent crashing if testing locally without keys
        if (!CONFIG.token && process.env.NODE_ENV !== 'production') {
            console.log("⚠️ SIMULATION: PawaPay keys missing. Simulating Deposit Success.");
            return { success: true, status: 'SIMULATED', depositId: depositId };
        }

        return { success: false, error: error.message };
    }
};

// ==========================================
// 2. PAYOUTS (DISBURSEMENTS: Vendors & Riders cashing out)
// ==========================================
exports.initiatePayout = async (amount, phoneNumber, payoutReference, description = "Zamdey Payout") => {
    const payoutId = uuidv4(); // Unique ID for PawaPay tracking
    const cleanPhone = formatPhone(phoneNumber);
    const correspondent = getCorrespondent(cleanPhone);

    console.log(`💸 PawaPay [PAYOUT]: Sending ${amount} XAF to ${cleanPhone} via ${correspondent} (Ref: ${payoutReference})`);

    try {
        const response = await axios.post(
            `${CONFIG.baseUrl}/payouts`,
            {
                payoutId: payoutId,
                amount: amount.toString(),
                currency: "XAF",
                country: "CMR",
                correspondent: correspondent,
                recipient: {
                    type: "MSISDN",
                    address: cleanPhone
                },
                statementDescription: description
            },
            {
                headers: {
                    'Authorization': `Bearer ${CONFIG.token}`,
                    'Content-Type': 'application/json'
                }
            }
        );

        return { 
            success: true, 
            status: 'PENDING', 
            payoutId: payoutId, 
            originalData: response.data 
        };

    } catch (error) {
        console.error("❌ PawaPay Payout Error:", error.response?.data || error.message);

        if (!CONFIG.token && process.env.NODE_ENV !== 'production') {
            console.log("⚠️ SIMULATION: PawaPay keys missing. Simulating Payout Success.");
            return { success: true, status: 'SIMULATED', payoutId: payoutId };
        }

        return { success: false, error: error.message };
    }
};