<?php
// Copy this file to config.php and fill in your own values.
// config.php holds secrets and must never be committed or shared.

return [
    // A MySQL database you create in Hostinger's cPanel (MySQL Databases).
    'db' => [
        'host' => 'localhost',
        'name' => 'yourcpanel_brainpress',
        'user' => 'yourcpanel_bp',
        'pass' => 'the-database-password-you-set',
    ],

    // The enrollment key the Brain Press app sends when a new computer
    // registers. Put this same value in the app's control.config.json.
    // Make it long and random. Anyone who has it can enroll a computer
    // (but still cannot use cPanel until you approve it in the dashboard).
    'enrollment_key' => 'change-me-to-a-long-random-string',

    // The password you type to open the dashboard. Generate the hash once
    // with:  php -r "echo password_hash('your-password', PASSWORD_DEFAULT);"
    'dashboard_password_hash' => '$2y$10$replace.this.with.a.real.bcrypt.hash',

    // true  (default): new computers are approved automatically and can work
    //                  right away; you still see every one and can block any.
    // false          : new computers start as 'pending' and cannot use cPanel
    //                  until you approve them from the dashboard.
    'auto_approve' => true,
];
