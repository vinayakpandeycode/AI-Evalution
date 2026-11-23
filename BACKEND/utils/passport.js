const dotenv = require("dotenv");
dotenv.config();
const passport = require("passport");
const GoogleStrategy = require("passport-google-oauth20").Strategy;
const User = require("../models/User");
const { getGoogleCallbackUrl } = require("./authConfig");


passport.use(
    new GoogleStrategy(
        {
            clientID: process.env.GOOGLE_CLIENT_ID,
            clientSecret: process.env.GOOGLE_CLIENT_SECRET,
            callbackURL: getGoogleCallbackUrl(),
            passReqToCallback: false,
        },
        async (accessToken, refreshToken, profile, done) => {
            try {
                const email = profile.emails?.[0]?.value?.trim().toLowerCase();
                if (!email) {
                    return done(new Error("Google account email is unavailable"), null);
                }

                let user = await User.findOne({ googleId: profile.id });

                if (!user) {
                    user = await User.findOne({ email });
                    if (!user) {
                        user = new User({
                            googleId: profile.id,
                            name: profile.displayName,
                            email,
                        });
                    } else {
                        user.googleId = profile.id;
                        if (!user.name && profile.displayName) {
                            user.name = profile.displayName;
                        }
                    }

                    await user.save();
                }

                return done(null, user);
            } catch (err) {
                return done(err, null);
            }
        }
    )
);

module.exports = passport;