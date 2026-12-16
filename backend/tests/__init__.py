"""
FidesOrigin 测试入口模块
在导入任何应用模块之前设置测试环境
"""
import os
import sys
from pathlib import Path

# 必须在导入任何应用模块之前设置测试数据库
os.environ.setdefault("TEST_DATABASE_URL", "postgresql+asyncpg://fidesorigin:fidesorigin@localhost:5432/fidesorigin_test")
os.environ["DB_PASSWORD"] = "fidesorigin"
os.environ["SECRET_KEY"] = "test-secret-key-at-least-32-characters-long"

# 确保测试目录在路径中
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

# 现在可以安全导入应用模块
from app.config import get_settings

# 验证配置
settings = get_settings()
