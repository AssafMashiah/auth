-- Migration: 0009_oauth_link_states
-- Description: An OAuth state says what it is for: a sign-in, or connecting a provider to the
-- account that is signed in.
--
-- A member who is signed in may connect Google to their account. The state of that authorization
-- is bound to the member who started it, so nobody else can finish it, and a sign-in callback
-- never accepts it. Every existing state is a sign-in state.

ALTER TABLE oauth_authorization_states
    ADD COLUMN intent TEXT NOT NULL DEFAULT 'sign_in' CHECK (intent IN ('sign_in', 'link'));

-- The account a link state was issued to. Empty for a sign-in state.
ALTER TABLE oauth_authorization_states
    ADD COLUMN user_id TEXT;
