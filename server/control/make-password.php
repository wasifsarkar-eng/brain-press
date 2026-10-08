<?php
// One-time helper: turns a password you type into the secure "hash" that goes
// into config.php as dashboard_password_hash.
//
// HOW TO USE:
//   1. Upload this file next to config.php.
//   2. Open it in your browser, type the password you want, click Make hash.
//   3. Copy the long line it shows into config.php.
//   4. DELETE this file from the server. (It reminds you to.)
declare(strict_types=1);

$hash = null;
if (($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'POST' && isset($_POST['password']) && $_POST['password'] !== '') {
    $hash = password_hash((string) $_POST['password'], PASSWORD_DEFAULT);
}
?>
<!doctype html>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Make dashboard password hash</title>
<body style="font:15px/1.6 system-ui,sans-serif; max-width:640px; margin:8vh auto; padding:0 16px; color:#111;">
  <h1 style="font-size:18px;">Make your dashboard password</h1>
  <p>Type the password you want to use to sign in to the Brain Press dashboard,
     then click the button.</p>
  <form method="post">
    <input type="text" name="password" placeholder="Choose a password"
           style="width:100%; padding:10px; font-size:15px; box-sizing:border-box;" autofocus>
    <button type="submit" style="margin-top:12px; padding:10px 16px; font-size:15px;">Make hash</button>
  </form>
  <?php if ($hash !== null): ?>
    <p style="margin-top:24px;"><strong>Copy this whole line</strong> into <code>config.php</code>
       as the value of <code>dashboard_password_hash</code>:</p>
    <textarea readonly rows="3" style="width:100%; font-family:ui-monospace,Consolas,monospace; font-size:13px; padding:10px; box-sizing:border-box;"><?= htmlspecialchars($hash, ENT_QUOTES) ?></textarea>
    <p style="color:#c0362c; margin-top:20px;"><strong>Important:</strong> once you have pasted it,
       delete this file (<code>make-password.php</code>) from the server.</p>
  <?php endif; ?>
</body>
