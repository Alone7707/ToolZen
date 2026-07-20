CREATE DATABASE IF NOT EXISTS personal_tools
DEFAULT CHARACTER SET utf8mb4
COLLATE utf8mb4_general_ci;

USE personal_tools;

CREATE TABLE IF NOT EXISTS users (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT 'user id',
  username VARCHAR(50) NOT NULL COMMENT 'username',
  password VARCHAR(255) NOT NULL COMMENT 'password hash',
  nickname VARCHAR(50) DEFAULT NULL COMMENT 'nickname',
  email VARCHAR(100) DEFAULT NULL COMMENT 'email',
  status TINYINT NOT NULL DEFAULT 1 COMMENT 'status',
  last_login_time DATETIME DEFAULT NULL COMMENT 'last login time',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT 'created time',
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT 'updated time',
  PRIMARY KEY (id),
  UNIQUE KEY uk_username (username),
  UNIQUE KEY uk_email (email)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='users';

CREATE TABLE IF NOT EXISTS user_settings (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT 'setting id',
  user_id BIGINT UNSIGNED NOT NULL DEFAULT 1 COMMENT 'user id',
  settings_json TEXT DEFAULT NULL COMMENT 'settings json',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT 'created time',
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT 'updated time',
  PRIMARY KEY (id),
  UNIQUE KEY uk_user_id (user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='user settings';

CREATE TABLE IF NOT EXISTS quick_links (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT 'link id',
  user_id BIGINT UNSIGNED NOT NULL DEFAULT 1 COMMENT 'user id',
  title VARCHAR(100) NOT NULL COMMENT 'site title',
  url VARCHAR(500) NOT NULL COMMENT 'site url',
  icon VARCHAR(500) DEFAULT NULL COMMENT 'icon url',
  keywords VARCHAR(255) DEFAULT NULL COMMENT 'search keywords',
  category VARCHAR(50) DEFAULT NULL COMMENT 'category',
  sort_order INT NOT NULL DEFAULT 0 COMMENT 'sort order',
  open_count INT NOT NULL DEFAULT 0 COMMENT 'open count',
  is_favorite TINYINT NOT NULL DEFAULT 0 COMMENT 'favorite flag',
  status TINYINT NOT NULL DEFAULT 1 COMMENT 'status',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT 'created time',
  PRIMARY KEY (id),
  KEY idx_user_id (user_id),
  KEY idx_title (title),
  KEY idx_category (category)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='quick links';

CREATE TABLE IF NOT EXISTS plugins (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT 'plugin id',
  user_id BIGINT UNSIGNED DEFAULT NULL COMMENT 'user id',
  name VARCHAR(100) NOT NULL COMMENT 'plugin name',
  code VARCHAR(100) NOT NULL COMMENT 'plugin code',
  description VARCHAR(500) DEFAULT NULL COMMENT 'description',
  keywords TEXT DEFAULT NULL COMMENT 'keywords json',
  enabled TINYINT NOT NULL DEFAULT 1 COMMENT 'enabled flag',
  plugin_type VARCHAR(50) DEFAULT 'builtin' COMMENT 'plugin type',
  entry VARCHAR(255) DEFAULT NULL COMMENT 'entry path',
  icon VARCHAR(500) DEFAULT NULL COMMENT 'icon url',
  version VARCHAR(20) DEFAULT '1.0.0' COMMENT 'version',
  author VARCHAR(100) DEFAULT NULL COMMENT 'author',
  permissions_json TEXT DEFAULT NULL COMMENT 'permissions json',
  config_json TEXT DEFAULT NULL COMMENT 'config json',
  PRIMARY KEY (id),
  UNIQUE KEY uk_code (code),
  KEY idx_user_id (user_id),
  KEY idx_name (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='plugins';

CREATE TABLE IF NOT EXISTS plugin_settings (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT 'setting id',
  user_id BIGINT UNSIGNED NOT NULL DEFAULT 1 COMMENT 'user id',
  plugin_id BIGINT UNSIGNED NOT NULL COMMENT 'plugin id',
  setting_key VARCHAR(100) NOT NULL COMMENT 'setting key',
  setting_value TEXT COMMENT 'setting value',
  value_type VARCHAR(20) DEFAULT 'string' COMMENT 'value type',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT 'created time',
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT 'updated time',
  PRIMARY KEY (id),
  UNIQUE KEY uk_plugin_setting (user_id, plugin_id, setting_key),
  KEY idx_user_plugin (user_id, plugin_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='plugin settings';

CREATE TABLE IF NOT EXISTS user_plugins (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT 'user plugin id',
  user_id BIGINT UNSIGNED NOT NULL DEFAULT 1 COMMENT 'user id',
  plugin_id BIGINT UNSIGNED NOT NULL COMMENT 'plugin id',
  is_enabled TINYINT NOT NULL DEFAULT 1 COMMENT 'enabled flag',
  sort_order INT NOT NULL DEFAULT 0 COMMENT 'sort order',
  install_time DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT 'install time',
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT 'updated time',
  PRIMARY KEY (id),
  UNIQUE KEY uk_user_plugin (user_id, plugin_id),
  KEY idx_user_id (user_id),
  KEY idx_plugin_id (plugin_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='user plugins';

CREATE TABLE IF NOT EXISTS clipboard_histories (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT 'record id',
  user_id BIGINT UNSIGNED NOT NULL DEFAULT 1 COMMENT 'user id',
  content_type VARCHAR(20) NOT NULL DEFAULT 'text' COMMENT 'content type',
  content TEXT NOT NULL COMMENT 'content',
  source_app VARCHAR(100) DEFAULT NULL COMMENT 'source app',
  favorite TINYINT NOT NULL DEFAULT 0 COMMENT 'favorite flag',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT 'created time',
  PRIMARY KEY (id),
  KEY idx_user_id (user_id),
  KEY idx_created_at (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='clipboard histories';

CREATE TABLE IF NOT EXISTS custom_commands (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT 'command id',
  user_id BIGINT UNSIGNED NOT NULL DEFAULT 1 COMMENT 'user id',
  command_name VARCHAR(100) NOT NULL COMMENT 'command name',
  command_key VARCHAR(100) NOT NULL COMMENT 'command key',
  command_type VARCHAR(50) NOT NULL COMMENT 'command type',
  command_value VARCHAR(500) NOT NULL COMMENT 'command value',
  run_count INT NOT NULL DEFAULT 0 COMMENT 'run count',
  PRIMARY KEY (id),
  KEY idx_user_id (user_id),
  KEY idx_command_key (command_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='custom commands';

CREATE TABLE IF NOT EXISTS operation_logs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT 'log id',
  user_id BIGINT UNSIGNED NOT NULL DEFAULT 1 COMMENT 'user id',
  log_type VARCHAR(50) NOT NULL COMMENT 'log type',
  target VARCHAR(255) NOT NULL COMMENT 'target',
  detail VARCHAR(500) DEFAULT NULL COMMENT 'detail',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT 'created time',
  PRIMARY KEY (id),
  KEY idx_user_id (user_id),
  KEY idx_log_type (log_type),
  KEY idx_created_at (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='operation logs';

CREATE TABLE IF NOT EXISTS search_histories (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT 'search history id',
  user_id BIGINT UNSIGNED NOT NULL DEFAULT 1 COMMENT 'user id',
  keyword VARCHAR(255) NOT NULL COMMENT 'keyword',
  result_type VARCHAR(50) NOT NULL COMMENT 'result type',
  title VARCHAR(255) NOT NULL COMMENT 'title',
  description VARCHAR(500) DEFAULT NULL COMMENT 'description',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT 'created time',
  PRIMARY KEY (id),
  KEY idx_user_id (user_id),
  KEY idx_keyword (keyword),
  KEY idx_created_at (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='search histories';
