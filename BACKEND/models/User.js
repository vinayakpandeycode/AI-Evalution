const mongoose = require("mongoose");

const UserSchema = new mongoose.Schema({
    name: { type: String, trim: true },
    email: { type: String, unique: true, lowercase: true, trim: true },
    password: String,
    googleId: String,
});

module.exports = mongoose.model("User", UserSchema);