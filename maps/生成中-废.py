
import json

WIDTH = 20
HEIGHT = 20

# 生成节点
# 注意：x/y 必须写真实坐标，否则前端所有节点会叠在 (0,0)
nodes = [
    {
        "id": y * WIDTH + x,
        "x": x,
        "y": y
    }
    for y in range(HEIGHT)
    for x in range(WIDTH)
]

# 生成无向边
edges = []

# 只向右、向下及两个向下斜方向连接，
# 避免无向边重复
directions = [
    (0, 1),    # 右
    (1, 0),    # 下
    (1, -1),   # 左下
    (1, 1)     # 右下
]

for y in range(HEIGHT):
    for x in range(WIDTH):
        node_id = y * WIDTH + x

        for dy, dx in directions:
            nx = x + dx
            ny = y + dy

            # 边界检查，不允许越界或环绕
            if 0 <= nx < WIDTH and 0 <= ny < HEIGHT:
                neighbor_id = ny * WIDTH + nx
                edges.append([node_id, neighbor_id])

# 生成地图
graph = {
    "format": "tugraph/1",
    "name": "grid-20x20-八方向",
    "type": "grid",
    "width": WIDTH,
    "height": HEIGHT,
    "diagonal": True,
    "nodes": nodes,
    "edges": edges
}

# 保存 JSON（写到脚本所在目录，不受双击时的当前目录影响）
import os
out_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "grid-20x20.json")
with open(out_path, "w", encoding="utf-8") as f:
    json.dump(graph, f, ensure_ascii=False, indent=2)

print("地图生成成功")
print(f"节点数量：{len(nodes)}")
print(f"边数量：{len(edges)}")
print(f"文件：{out_path}")
