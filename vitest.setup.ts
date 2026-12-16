// No test asks the real Tailscale of the computer that runs them: the ones about addresses bring a pretend one.
process.env.TASKBOARD_TAILSCALE = '/nonexistent/tailscale-for-tests';
