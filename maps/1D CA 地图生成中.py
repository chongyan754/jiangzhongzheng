
import json
import numpy as np
import os
import sys
import subprocess

# =========================
# 配置
# =========================

L = 7

WIDTH = 1000
HEIGHT = 1000
ITERATIONS = 1000


np.random.seed(42)

# 获取脚本所在目录
BASE_DIR = os.path.dirname(os.path.abspath(__file__))

# comput.exe 路径
COMPUT_EXE = os.path.join(BASE_DIR, "comput.exe")


# =========================
# 输入规则
# =========================

print("=" * 45)
print("       1D Cellular Automaton Graph Generator")
print("=" * 45)

rule = input("\n请输入 27 位三进制规则: ").strip()
OUTPUT_FILE = rule+".json"

if len(rule) != 27:
    raise ValueError("错误：规则字符串必须为 27 位")

if any(c not in "012" for c in rule):
    raise ValueError("错误：规则字符串只能包含 0、1、2")

# 检查 C 程序
if not os.path.isfile(COMPUT_EXE):
    raise FileNotFoundError(
        f"找不到 comput.exe！\n"
        f"请将 comput.exe 放在 Python 脚本同一目录：\n"
        f"{COMPUT_EXE}"
    )

# =========================
# 调用 C 程序
# =========================

print("\n[1/5] 正在生成元胞自动机状态转移表...")

binary_file = os.path.join(BASE_DIR, rule)

# 删除旧文件，避免误读上一次的结果
if os.path.exists(binary_file):
    os.remove(binary_file)

result = subprocess.run(
    [COMPUT_EXE, rule, str(L)],
    cwd=BASE_DIR,
    capture_output=True,
    text=True,
    encoding="utf-8",
    errors="replace"
)

if result.returncode != 0:
    print("\nC 程序运行失败：")
    print(result.stdout)
    print(result.stderr)
    raise RuntimeError("comput.exe 执行失败")

if result.stdout:
    print(result.stdout)

if not os.path.isfile(binary_file):
    raise FileNotFoundError("C 程序没有生成预期的二进制文件")

# =========================
# 读取二进制文件
# =========================

print("[2/5] 正在读取状态转移表...")

data = np.fromfile(binary_file, dtype="<u2")

n = 3 ** L

if len(data) != n:
    raise ValueError(
        f"二进制文件大小错误："
        f"预期 {n} 个状态，实际 {len(data)} 个"
    )

if np.any(data >= n):
    raise ValueError("发现超出状态编号范围的数据")

print(f"状态数量: {n}")
print(f"二进制文件大小: {os.path.getsize(binary_file)} bytes")

# =========================
# 构建图
# =========================

print("[3/5] 正在构建图...")

nodes = [
    {
        "id": i,
        "state": np.base_repr(i, base=3).zfill(L)
    }
    for i in range(n)
]

edges = np.column_stack((
    np.arange(n, dtype=int),
    data.astype(int)
)).tolist()

edge_array = np.asarray(edges, dtype=int)

print(f"节点数量: {len(nodes)}")
print(f"边数量: {len(edges)}")

# =========================
# 初始化：椭圆云团
# =========================

center = np.array([WIDTH / 2, HEIGHT / 2])

positions = np.random.normal(
    loc=center,
    scale=[WIDTH * 0.19, HEIGHT * 0.19],
    size=(n, 2)
)

k = np.sqrt(WIDTH * HEIGHT / n)

# =========================
# 力导向布局
# =========================

print("[4/5] 正在进行力导向布局...")

for iteration in range(ITERATIONS):

    delta = (
        positions[:, None, :]
        - positions[None, :, :]
    )

    distance = np.linalg.norm(delta, axis=2)
    distance = np.maximum(distance, 0.1)

    np.fill_diagonal(distance, np.inf)

    # 节点排斥
    repulsion = (
        delta * (k * k / distance**2)[:, :, None]
    )

    force = repulsion.sum(axis=1)

    # 连边吸引
    if len(edge_array):

        src = edge_array[:, 0]
        dst = edge_array[:, 1]

        edge_delta = positions[dst] - positions[src]

        edge_distance = np.linalg.norm(
            edge_delta, axis=1
        )

        attraction = (
            edge_delta * (edge_distance / k)[:, None]
        )

        np.add.at(force, src, attraction)
        np.add.at(force, dst, -attraction)

    # 柔性椭圆约束
    normalized = (positions - center) / np.array([
        WIDTH * 0.42,
        HEIGHT * 0.42
    ])

    radius = np.linalg.norm(normalized, axis=1)

    outside = np.maximum(radius - 0.85, 0)

    boundary_force = (
        normalized
        * outside[:, None]
        * 2.0
    )

    force -= boundary_force

    # 温度衰减
    temperature = 10 * (
        1 - iteration / ITERATIONS
    ) + 0.2

    force_length = np.linalg.norm(
        force, axis=1, keepdims=True
    )

    force_length = np.maximum(force_length, 0.001)

    movement = (
        force / force_length
    ) * np.minimum(force_length, temperature)

    positions += movement

    if iteration % 100 == 0:
        print(f"布局进度: {iteration}/{ITERATIONS}")

# =========================
# 平移缩放到画布
# 不改变内部形状
# =========================

minimum = positions.min(axis=0)
maximum = positions.max(axis=0)

span = np.maximum(maximum - minimum, 1)

scale = min(
    (WIDTH - 100) / span[0],
    (HEIGHT - 100) / span[1]
)

positions = (
    positions - (minimum + maximum) / 2
) * scale + center

# =========================
# 构建最终 JSON
# =========================

for i, node in enumerate(nodes):
    node["x"] = round(float(positions[i, 0]), 2)
    node["y"] = round(float(positions[i, 1]), 2)

graph = {
    "format": "tugraph/1",
    "name": "star-500",
    "type": "generic",
    "width": WIDTH,
    "height": HEIGHT,
    "diagonal": False,
    "nodes": nodes,
    "edges": edges
}

# =========================
# 保存 JSON
# =========================

output_path = os.path.join(BASE_DIR, OUTPUT_FILE)

with open(output_path, "w", encoding="utf-8") as f:
    json.dump(
        graph,
        f,
        ensure_ascii=False,
        indent=2
    )
    f.flush()
    os.fsync(f.fileno())

# =========================
# 验证 JSON
# =========================

with open(output_path, "r", encoding="utf-8") as f:
    check = json.load(f)

print("\n[5/5] JSON 验证成功")

print("\n" + "=" * 45)
print("             GENERATION COMPLETE")
print("=" * 45)

print(f"规则: {rule}")
print(f"自动机长度: {L}")
print(f"节点数量: {len(check['nodes'])}")
print(f"边数量: {len(check['edges'])}")
print(f"布局迭代: {ITERATIONS}")
print(f"画布尺寸: {WIDTH} x {HEIGHT}")
print(f"文件大小: {os.path.getsize(output_path)} bytes")
print(f"\n输出文件: {output_path}")

print("\n" + "=" * 45)
