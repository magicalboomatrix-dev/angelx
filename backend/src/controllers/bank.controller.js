const BankCard = require('../models/BankCard');

exports.getBankCards = async (req, res) => {
  try {
    const banks = await BankCard.find({ userId: req.user.id }).sort({ createdAt: -1 }).limit(20).lean();
    return res.json({ banks });
  } catch (err) { console.error('Get bank cards error:', err); return res.status(500).json({ error: 'Failed to fetch bank cards' }); }
};

exports.addBankCard = async (req, res) => {
  try {
    const { accountNo, ifsc, payeeName, bankName } = req.body;
    if (!accountNo || !ifsc || !payeeName) return res.status(400).json({ error: 'Account number, IFSC/SWIFT and payee name are required' });
    const bank = await BankCard.create({ userId: req.user.id, accountNo, ifsc: ifsc.toUpperCase(), payeeName, bankName: bankName || '' });
    return res.json({ message: 'Bank card added successfully', bank });
  } catch (err) { console.error('Add bank card error:', err); return res.status(500).json({ error: 'Failed to add bank card' }); }
};

exports.deleteBankCard = async (req, res) => {
  try {
    const { id } = req.body;
    if (!id) return res.status(400).json({ error: 'Bank card ID is required' });
    const bank = await BankCard.findOne({ _id: id, userId: req.user.id });
    if (!bank) return res.status(404).json({ error: 'Bank card not found' });
    await BankCard.deleteOne({ _id: id });
    return res.json({ message: 'Bank card deleted successfully' });
  } catch (err) { console.error('Delete bank card error:', err); return res.status(500).json({ error: 'Failed to delete bank card' }); }
};

exports.selectBank = async (req, res) => {
  try {
    const { bankId } = req.body;
    const userId = req.user?.id;
    if (!userId || !bankId) return res.status(400).json({ error: 'Bank ID is required' });

    const bank = await BankCard.findOne({ _id: bankId, userId });
    if (!bank) return res.status(404).json({ error: 'Bank card not found' });

    await BankCard.updateMany({ userId }, { isSelected: false });
    await BankCard.updateOne({ _id: bankId }, { isSelected: true });

    return res.json({ message: 'Bank selected successfully' });
  } catch (err) { console.error('Select bank error:', err); return res.status(500).json({ error: 'Failed to select bank' }); }
};