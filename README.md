# KataGo Go Web — 最强开源围棋 AI 网页版

> 🏆 **Powered by KataGo — the strongest open-source Go AI engine in the world**
> 由目前最强开源围棋 AI 引擎 KataGo（b28 职业级神经网络）驱动，在浏览器中直接对弈的围棋应用。

一个**本地运行、浏览器对弈**的围棋 AI 应用：KataGo 引擎 + 现代玻璃拟态界面。无需 GPU、无需安装客户端，`node server.js` 一条命令即可与职业级 AI 对弈。

![Node](https://img.shields.io/badge/Node.js-18%2B-339933?logo=node.js&logoColor=white)
![KataGo](https://img.shields.io/badge/KataGo-1.17.1-00aaff)
![License](https://img.shields.io/badge/License-MIT-blue)
![Platform](https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey)

---

## ✨ 功能特性

- **最强 AI 对弈**：KataGo v1.17.1 引擎 + b28 神经网络（kata1-b28c512nbt，7280 万参数），棋力职业级
- **开局选择执黑/执白**，AI 自动应手
- **19 / 13 / 9 路棋盘**，点击落子，悬停预览
- **完整围棋规则**：提子（吃子自动消失）、禁入点、打劫，全部服务端权威判定，显示双方提子数
- **数子功能**：双方连续停一手后自动数子（中国规则、贴目 7.5），棋盘叠加 AI 领地图，可**同意或拒绝**
- **实时分析**：显示黑方胜率、目差、候选点（各点胜率标注）
- **双引擎模型**：b28（强，默认）↔ b18（快）一键切换
- **可调思考量**：快 / 标准 / 强 / 极强（12 秒硬上限，保证 ≤15 秒响应）
- **落子音效**：Web Audio 合成木棋"嗒"声（无需音频文件）
- **AVX2 加速**：自动检测并优先使用 AVX2 版引擎（比普通版快约 1.7 倍）
- **现代 UI**：shadcn/21st.dev 风格深色玻璃拟态设计

## 🚀 快速开始

### 前置要求
- [Node.js](https://nodejs.org/) 18+
- 网络（首次需下载模型，约 350MB）

### Windows

```powershell
# 1. 一键下载引擎 + 模型
powershell -ExecutionPolicy Bypass -File setup.ps1

# 2. 启动服务
cd go-web
node server.js
```

### macOS / Linux

```bash
# 1. 从 KataGo Releases 下载本平台引擎并解压到 katago/bin/（或 katago/bin-avx2/）
#    https://github.com/lightvector/KataGo/releases
#    注意：Linux 的 zip 解压后文件名是 katago，需重命名为 katago.exe

# 2. 下载模型（默认 b28；计分引擎用 b18，需重命名为 model.bin.gz）
mkdir -p katago
curl -L -o katago/model-b28.bin.gz \
  https://media.katagotraining.org/uploaded/networks/models/kata1/kata1-b28c512nbt-s13255194368-d5935380940.bin.gz

# 3. 启动
cd go-web && node server.js
```

打开浏览器访问 **http://127.0.0.1:8787**

## 📸 界面预览

*(欢迎提交截图 PR)*

| 对弈界面 | 数子结果 |
|---|---|
| 深色玻璃拟态棋盘 + 侧栏控制面板 | 中国规则数子 + AI 领地图 + 同意/拒绝 |

## 🧠 关于"最强开源围棋 AI"

- **KataGo**（[github.com/lightvector/KataGo](https://github.com/lightvector/KataGo)）是当前公认**最强的开源围棋引擎**，远超 Leela Zero 等其他开源引擎，与 DeepMind 闭源的 AlphaGo 系列同属顶尖水平
- 本项目默认使用 **b28 神经网络**（kata1-b28c512nbt，约 7280 万参数，训练了 132 亿局面），棋力相当于职业棋手
- 模型由 [katagotraining.org](https://katagotraining.org) 社区分布式训练产出，完全免费

## 📁 项目结构

```
├── go-web/               # 应用代码
│   ├── server.js         # Node 后端：KataGo 分析引擎通信 + GTP 计分 + REST API + 静态托管
│   ├── web_analysis.cfg  # KataGo 引擎配置（16 线程、12 秒上限）
│   └── public/           # 前端（棋盘渲染、规则展示、音效、数子流程）
├── katago/               # 引擎与模型（模型由 setup.ps1 下载）
│   ├── bin/              # KataGo Windows eigen 版（已随仓库附带）
│   ├── bin-avx2/         # KataGo Windows AVX2 版（已随仓库附带，优先使用）
│   ├── model.bin.gz      # b18 模型（计分引擎用，setup.ps1 下载）
│   └── model-b28.bin.gz  # b28 模型（默认，setup.ps1 下载）
├── setup.ps1             # Windows 一键安装脚本
└── README.md
```

## 🔌 REST API

| 接口 | 方法 | 说明 |
|---|---|---|
| `/api/health` | GET | 服务与引擎状态（当前模型） |
| `/api/state` | GET | 当前棋盘（含提子）、棋谱、提子数 |
| `/api/new-game` | POST | `{boardSize: 9\|13\|19}` 新对局 |
| `/api/play` | POST | `{vertex:'Q16'\|'pass'}` 落子（颜色自动按轮次） |
| `/api/undo` | POST | `{n}` 悔棋 |
| `/api/ai-move` | POST | `{maxVisits}` AI 落子（含胜率/目差/候选点） |
| `/api/analyze` | POST | `{maxVisits, includeOwnership}` 只分析 |
| `/api/score` | POST | 数子：GTP `final_score` + 领地图 |
| `/api/model` | POST | `{name:'b18'\|'b28'}` 切换模型 |

## ⚡ 性能说明

- 引擎为 CPU（Eigen+AVX2）版，无需 GPU；启动自动预热，首手无需等待
- AI 思考时间主要取决于**机器负载**：空闲时极强档（200 次搜索）约 2 秒；机器繁忙时快档也可能 5~9 秒
- 所有档位 12 秒搜索硬上限，保证响应 ≤15 秒

## 📜 许可与致谢

- 本项目代码：MIT License
- [KataGo](https://github.com/lightvector/KataGo)：MIT License
- 神经网络模型：由 [katagotraining.org](https://katagotraining.org) 社区训练，自由使用
- 数子基于中国规则（贴目 7.5），死子判断以双方共识为准
